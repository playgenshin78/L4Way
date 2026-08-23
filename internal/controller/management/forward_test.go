package management

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/spec"
)

func TestResolveForwardTargetAcceptsIPv4AndDomain(t *testing.T) {
	server := &Server{config: Config{
		TargetResolveTimeout: time.Second,
		ResolveTargetIPv4: func(_ context.Context, hostname string) (netip.Addr, error) {
			if hostname != "example.com" {
				return netip.Addr{}, errors.New("unexpected hostname")
			}
			return netip.MustParseAddr("198.51.100.44"), nil
		},
	}}

	domain, err := server.resolveForwardTarget(context.Background(), forwardEndpointPayload{Address: "Example.COM.", Port: 443})
	if err != nil || domain.Hostname != "example.com" || domain.Address.String() != "198.51.100.44" {
		t.Fatalf("domain target = %+v, %v", domain, err)
	}
	ip, err := server.resolveForwardTarget(context.Background(), forwardEndpointPayload{Address: "192.0.2.20", Port: 80})
	if err != nil || ip.Hostname != "" || ip.Address.String() != "192.0.2.20" {
		t.Fatalf("IP target = %+v, %v", ip, err)
	}
	if _, err := server.resolveForwardTarget(context.Background(), forwardEndpointPayload{Address: "2001:db8::1", Port: 443}); err == nil {
		t.Fatal("IPv6 target was accepted")
	}
}

func TestTenantManualListenPortAndPortPoolErrorsHaveStableCodes(t *testing.T) {
	server := &Server{}
	_, err := server.resolveTunnelForwardInput(context.Background(), iam.Session{Account: iam.Account{Role: iam.RoleTenant}}, "tenant-a", cluster.Plan{}, forwardInput{
		LineID: "line-a", Listen: spec.Endpoint{Port: 12000},
	})
	if !errors.Is(err, errTenantManualListenPort) {
		t.Fatalf("manual tenant listen port error = %v", err)
	}
	manualResponse := httptest.NewRecorder()
	server.writeRepositoryError(manualResponse, err)
	if manualResponse.Code != http.StatusForbidden || !strings.Contains(manualResponse.Body.String(), `"code":"forbidden_field"`) {
		t.Fatalf("manual port response status=%d body=%s", manualResponse.Code, manualResponse.Body.String())
	}

	template := store.TunnelTemplate{
		ListenAddress: netip.MustParseAddr("198.51.100.10"), PortStart: 12000, PortEnd: 12001,
	}
	plan := cluster.Plan{Forwards: []cluster.Forward{
		{Listen: spec.Endpoint{Address: template.ListenAddress, Port: 12000}},
		{Listen: spec.Endpoint{Address: template.ListenAddress, Port: 12001}},
	}}
	if _, err := allocateTunnelPort(plan, template); !errors.Is(err, errLinePortPoolExhausted) {
		t.Fatalf("full port pool error = %v", err)
	}
	poolResponse := httptest.NewRecorder()
	server.writeRepositoryError(poolResponse, fmt.Errorf("%w: 当前线路没有可用端口，请联系管理员", errLinePortPoolExhausted))
	if poolResponse.Code != http.StatusConflict || !strings.Contains(poolResponse.Body.String(), `"code":"line_port_pool_exhausted"`) ||
		!strings.Contains(poolResponse.Body.String(), "当前线路没有可用端口") {
		t.Fatalf("port pool response status=%d body=%s", poolResponse.Code, poolResponse.Body.String())
	}
}

func TestEnsureRelayServiceCIDRSelectsFirstNonConflictingRange(t *testing.T) {
	plan := cluster.Plan{
		BackendPools: []cluster.BackendPool{{
			ID: "pool-a", Backends: []cluster.Backend{{
				ID: "primary", Target: spec.Endpoint{Address: netip.MustParseAddr("10.253.0.8"), Port: 443},
			}},
		}},
	}
	if err := ensureRelayServiceCIDR(&plan); err != nil {
		t.Fatal(err)
	}
	if len(plan.ServiceCIDRs) != 1 || plan.ServiceCIDRs[0].String() != "10.253.1.0/24" {
		t.Fatalf("selected service CIDRs = %v, want 10.253.1.0/24", plan.ServiceCIDRs)
	}

	existing := netip.MustParsePrefix("10.200.0.0/24")
	plan.ServiceCIDRs = []netip.Prefix{existing}
	if err := ensureRelayServiceCIDR(&plan); err != nil || len(plan.ServiceCIDRs) != 1 || plan.ServiceCIDRs[0] != existing {
		t.Fatalf("existing service CIDR was not preserved: %v, %v", plan.ServiceCIDRs, err)
	}
}
