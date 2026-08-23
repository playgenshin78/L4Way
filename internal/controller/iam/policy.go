package iam

import (
	"errors"
	"fmt"
	"math"
	"net/netip"
	"sort"
	"strings"
	"time"

	"l4way.local/l4way/internal/spec"
)

var (
	protectedTargetCIDRs = mustPrefixes("0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/4", "240.0.0.0/4")
	privateTargetCIDRs   = mustPrefixes("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)

func (p Policy) Validate() error {
	if err := ValidateInternalID("tenant_id", p.TenantID); err != nil {
		return err
	}
	if p.ResourceVersion == 0 {
		return errors.New("policy resource_version must be greater than zero")
	}
	if p.MaxForwards > 1_000_000 {
		return errors.New("max_forwards exceeds the supported limit")
	}
	if p.IngressRateLimitBPS > math.MaxInt64 || p.EgressRateLimitBPS > math.MaxInt64 || p.TrafficQuotaBytes > math.MaxInt64 {
		return errors.New("policy numeric limit exceeds SQLite integer range")
	}
	switch p.EffectiveTrafficQuotaMode() {
	case TrafficQuotaUnlimited:
		if p.TrafficQuotaBytes != 0 {
			return errors.New("unlimited traffic quota must not set quota bytes")
		}
	case TrafficQuotaLifetime, TrafficQuotaMonthly:
		if p.TrafficQuotaBytes == 0 {
			return errors.New("limited traffic quota must set quota bytes")
		}
	default:
		return fmt.Errorf("traffic quota mode %q is unsupported", p.TrafficQuotaMode)
	}
	seenProtocols := make(map[spec.Protocol]bool)
	for _, protocol := range p.AllowedProtocols {
		if protocol != spec.ProtocolTCP && protocol != spec.ProtocolUDP {
			return fmt.Errorf("allowed protocol %q is unsupported", protocol)
		}
		if seenProtocols[protocol] {
			return fmt.Errorf("allowed protocol %q is duplicated", protocol)
		}
		seenProtocols[protocol] = true
	}
	if _, err := parsePrefixes("denied_target_cidrs", p.DeniedTargetCIDRs); err != nil {
		return err
	}
	return nil
}

func (p Policy) AuthorizeForward(forward spec.ForwardSpec, currentForwardCount uint32, tenantExpiresAt *time.Time, now time.Time) error {
	if err := p.Validate(); err != nil {
		return err
	}
	if forward.UserID != p.TenantID {
		return violation("forward does not belong to the authenticated tenant")
	}
	// Zero means no count cap. The UI represents this as an empty limit field.
	if p.MaxForwards > 0 && currentForwardCount >= p.MaxForwards {
		return violation("forward limit has been reached")
	}
	if forward.PathMode != spec.PathViaExit && forward.PathMode != spec.PathDirect {
		return violation("forward path mode is unsupported")
	}
	if len(forward.Protocols) == 0 {
		return violation("至少选择一种协议")
	}
	for _, protocol := range forward.Protocols {
		if !protocolAllowed(p.AllowedProtocols, protocol) {
			return violation("所选协议不在允许范围内")
		}
	}
	if err := p.AuthorizeTarget(forward.Target.Address); err != nil {
		return err
	}
	if forward.RateLimit != nil {
		if p.IngressRateLimitBPS > 0 && forward.RateLimit.IngressBitsPerSecond > p.IngressRateLimitBPS {
			return violation("限速不能超过账号上限")
		}
		if p.EgressRateLimitBPS > 0 && forward.RateLimit.EgressBitsPerSecond > p.EgressRateLimitBPS {
			return violation("限速不能超过账号上限")
		}
	}
	if forward.TrafficQuota != nil && p.EffectiveTrafficQuotaMode() == TrafficQuotaLifetime && forward.TrafficQuota.Bytes > p.TrafficQuotaBytes {
		return violation("流量配额不能超过账号上限")
	}
	if forward.ExpiresAt != nil && !now.Before(*forward.ExpiresAt) {
		return violation("到期时间必须晚于当前时间")
	}
	if tenantExpiresAt != nil {
		if !now.Before(*tenantExpiresAt) {
			return violation("账号已到期")
		}
		if forward.ExpiresAt == nil || forward.ExpiresAt.After(*tenantExpiresAt) {
			return violation("到期时间不能晚于账号到期时间")
		}
	}
	return nil
}

// DataPlanePolicy converts the tenant-wide limits into the node-local policy
// carried by Desired State. Per-forward limits remain optional and, when
// present, are checked as stricter child limits by AuthorizeForward.
func (p Policy) DataPlanePolicy() (*spec.UserPolicySpec, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	var rateLimit *spec.RateLimitSpec
	if p.IngressRateLimitBPS > 0 || p.EgressRateLimitBPS > 0 {
		maximumRate := p.IngressRateLimitBPS
		if p.EgressRateLimitBPS > maximumRate {
			maximumRate = p.EgressRateLimitBPS
		}
		burstBytes := maximumRate / 80
		if maximumRate%80 != 0 {
			burstBytes++
		}
		if burstBytes < 64*1024 {
			burstBytes = 64 * 1024
		}
		rateLimit = &spec.RateLimitSpec{
			IngressBitsPerSecond: p.IngressRateLimitBPS,
			EgressBitsPerSecond:  p.EgressRateLimitBPS,
			BurstBytes:           burstBytes,
		}
	}
	var trafficQuota *spec.TrafficQuotaSpec
	if p.EffectiveTrafficQuotaMode() == TrafficQuotaLifetime {
		trafficQuota = &spec.TrafficQuotaSpec{Bytes: p.TrafficQuotaBytes, Policy: spec.QuotaPolicyPause}
	}
	if rateLimit == nil && trafficQuota == nil {
		return nil, nil
	}
	return &spec.UserPolicySpec{
		UserID: p.TenantID, RateLimit: rateLimit, TrafficQuota: trafficQuota, ResourceVersion: p.ResourceVersion,
	}, nil
}

// AuthorizeTarget applies system protections, the private-network permission
// and the tenant's deny list to a concrete address, including DNS refreshes.
func (p Policy) AuthorizeTarget(address netip.Addr) error {
	if !address.Is4() {
		return violation("目标地址暂只支持 IPv4")
	}
	for _, prefix := range protectedTargetCIDRs {
		if prefix.Contains(address) {
			return violation("目标地址位于系统保护网段内")
		}
	}
	if !p.AllowPrivateTargets {
		for _, prefix := range privateTargetCIDRs {
			if prefix.Contains(address) {
				return violation("当前账号未获准访问内网目标")
			}
		}
	}
	denied, _ := parsePrefixes("denied_target_cidrs", p.DeniedTargetCIDRs)
	for _, prefix := range denied {
		if prefix.Contains(address) {
			return violation("目标地址位于禁止网段内")
		}
	}
	return nil
}

func CanonicalizePolicy(policy Policy) Policy {
	policy.TrafficQuotaMode = policy.EffectiveTrafficQuotaMode()
	policy.DeniedTargetCIDRs = canonicalCIDRs(policy.DeniedTargetCIDRs)
	sort.Slice(policy.AllowedProtocols, func(i, j int) bool { return policy.AllowedProtocols[i] < policy.AllowedProtocols[j] })
	return policy
}

// EffectiveTrafficQuotaMode preserves the behavior of management clients from
// before quota windows were introduced: a non-zero quota meant a lifetime
// account cap, while zero meant unlimited.
func (p Policy) EffectiveTrafficQuotaMode() TrafficQuotaMode {
	if p.TrafficQuotaMode != "" {
		return p.TrafficQuotaMode
	}
	if p.TrafficQuotaBytes > 0 {
		return TrafficQuotaLifetime
	}
	return TrafficQuotaUnlimited
}

func violation(message string) error {
	return fmt.Errorf("%w: %s", ErrForbidden, message)
}

func parsePrefixes(name string, values []string) ([]netip.Prefix, error) {
	prefixes := make([]netip.Prefix, 0, len(values))
	seen := make(map[netip.Prefix]bool)
	for index, value := range values {
		prefix, err := netip.ParsePrefix(value)
		if err != nil || !prefix.Addr().Is4() {
			return nil, fmt.Errorf("%s[%d] is not an IPv4 CIDR", name, index)
		}
		prefix = prefix.Masked()
		if seen[prefix] {
			return nil, fmt.Errorf("%s contains duplicate %q", name, prefix)
		}
		seen[prefix] = true
		prefixes = append(prefixes, prefix)
	}
	return prefixes, nil
}

func canonicalCIDRs(values []string) []string {
	prefixes, err := parsePrefixes("cidrs", values)
	if err != nil {
		return append([]string(nil), values...)
	}
	result := make([]string, 0, len(prefixes))
	for _, prefix := range prefixes {
		result = append(result, prefix.String())
	}
	sort.Strings(result)
	return result
}

func protocolAllowed(allowed []spec.Protocol, candidate spec.Protocol) bool {
	for _, protocol := range allowed {
		if protocol == candidate {
			return true
		}
	}
	return false
}

func mustPrefixes(values ...string) []netip.Prefix {
	result := make([]netip.Prefix, 0, len(values))
	for _, value := range values {
		result = append(result, netip.MustParsePrefix(value))
	}
	return result
}

func ProtectedTargetCIDRs() []string {
	result := make([]string, 0, len(protectedTargetCIDRs))
	for _, prefix := range protectedTargetCIDRs {
		result = append(result, prefix.String())
	}
	return result
}

func PolicyReason(err error) string {
	if err == nil {
		return ""
	}
	return strings.TrimPrefix(err.Error(), ErrForbidden.Error()+": ")
}
