package management

import (
	"net/netip"
	"testing"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/spec"
)

/*
租户账号有到期时间时，转发也必须有一个不晚于它的到期时间。

踩过的坑：新建转发表单的「到期时间」默认留空，于是给任何一个设了有效期的
租户建转发都必然失败，而且报错说的是「到期时间不能晚于账号到期时间」——
用户根本没填过这一项，那句话对不上他刚做的事，只会让人反复去改一个空字段。

两处修：留空时继承租户的到期时间（handleCreateForward），以及把「没填」和
「填晚了」拆成两句话。这个测试盯住后一半。
*/
func TestForwardExpiryAgainstTenantExpiry(t *testing.T) {
	now := time.Date(2026, 9, 4, 0, 0, 0, 0, time.UTC)
	tenantExpiry := now.AddDate(0, 0, 20)
	policy := iam.Policy{
		TenantID:            "t-acme",
		AllowedProtocols:    []spec.Protocol{spec.ProtocolTCP},
		TrafficQuotaMode:    iam.TrafficQuotaUnlimited,
		ResourceVersion:     1,
		AllowPrivateTargets: true,
	}
	forward := func(expires *time.Time) spec.ForwardSpec {
		return spec.ForwardSpec{
			ID: "fwd-1", UserID: "t-acme", Protocols: []spec.Protocol{spec.ProtocolTCP},
			PathMode: spec.PathDirect, Lifecycle: spec.LifecycleActive, ResourceVersion: 1,
			Listen:    spec.Endpoint{Address: netip.MustParseAddr("203.0.113.10"), Port: 20001},
			Target:    spec.Endpoint{Address: netip.MustParseAddr("198.51.100.20"), Port: 443},
			ExpiresAt: expires,
		}
	}

	// 没填：说清楚是"必须填"，不能说成"填得太晚"
	err := policy.AuthorizeForward(forward(nil), 0, &tenantExpiry, now)
	if err == nil {
		t.Fatal("租户有到期时间时，没有到期时间的转发应当被拒绝")
	}
	if reason := iam.PolicyReason(err); reason != "该租户账号设置了到期时间，转发也必须设置到期时间" {
		t.Fatalf("没填到期时间时的说明对不上用户做的事: %q", reason)
	}

	// 填晚了：这才是"不能晚于"
	late := tenantExpiry.AddDate(0, 0, 1)
	err = policy.AuthorizeForward(forward(&late), 0, &tenantExpiry, now)
	if reason := iam.PolicyReason(err); reason != "转发的到期时间不能晚于该租户账号的到期时间" {
		t.Fatalf("填晚了时的说明不对: %q", reason)
	}

	// 正好等于账号到期时间：这是继承时会用的值，必须放行
	if err := policy.AuthorizeForward(forward(&tenantExpiry), 0, &tenantExpiry, now); err != nil {
		t.Fatalf("到期时间等于账号到期时间应当放行，却被拒绝: %v", err)
	}

	// 租户没有到期时间时，转发留空是允许的
	if err := policy.AuthorizeForward(forward(nil), 0, nil, now); err != nil {
		t.Fatalf("账号长期有效时转发可以不设到期时间，却被拒绝: %v", err)
	}
}
