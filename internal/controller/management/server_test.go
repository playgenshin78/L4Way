package management

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	controlv1 "l4way.local/l4way/gen/control/v1"
	"l4way.local/l4way/internal/cluster"
	shared "l4way.local/l4way/internal/control"
	controllercontrol "l4way.local/l4way/internal/controller/control"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/securechannel"
	"l4way.local/l4way/internal/spec"
)

type fakeNodeCommander struct {
	calls []struct {
		nodeID  string
		request controllercontrol.CommandRequest
	}
}

func (f *fakeNodeCommander) Dispatch(_ context.Context, nodeID string, request controllercontrol.CommandRequest) (*controlv1.NodeCommandResult, error) {
	f.calls = append(f.calls, struct {
		nodeID  string
		request controllercontrol.CommandRequest
	}{nodeID: nodeID, request: request})
	result := &controlv1.NodeCommandResult{
		RequestId:       "management-test-command",
		Kind:            request.Kind,
		Success:         true,
		CompletedAtUnix: time.Now().UTC().Unix(),
	}
	if request.Kind == controlv1.NodeCommandKind_NODE_COMMAND_KIND_TCP_CHECK {
		result.LatencyMicros = 12_400
	}
	return result, nil
}

func TestManagementOwnerTenantAuthorizationAndCSRF(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	repository, err := store.Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	ownerHash, err := iam.HashPassword("owner-password-for-management-test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CreateOwner(ctx, "owner", "Owner", ownerHash); err != nil {
		t.Fatal(err)
	}
	for _, nodeID := range []string{"node-a", "node-b"} {
		if _, _, err := repository.CreateEnrollmentToken(ctx, nodeID, 10*time.Minute); err != nil {
			t.Fatal(err)
		}
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	supportedSchemas, _ := json.Marshal(spec.SupportedSchemaVersions())
	for index, nodeID := range []string{"node-a", "node-b"} {
		observedAddresses, _ := json.Marshal([]store.ObservedAddress{{
			Address: fmt.Sprintf("198.51.100.%d", 10+index), InterfaceName: "eth0", Scope: "public", DefaultRoute: true,
		}})
		if err := repository.RecordHello(ctx, store.HelloRecord{
			NodeID: nodeID, AgentVersion: "test", Capabilities: capabilities, SupportedSchemas: supportedSchemas,
			ObservedAddresses: observedAddresses, ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	initialPlan := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "default", Revision: 1, NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{
			{
				ID: "node-a", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleIngress},
				ListenIPs: []netip.Addr{
					netip.MustParseAddr("198.51.100.10"),
					netip.MustParseAddr("198.51.100.12"), // legacy configured but not Agent-observed
				},
				FailureDomain: "zone-a", Capacity: cluster.Capacity{MaxForwards: 100},
				FabricLinks: []cluster.FabricLink{{
					ID: "link-a-b", PeerNodeID: "node-b", Transport: spec.FabricDirectL3, Interface: "eth1",
					LocalAddress: netip.MustParsePrefix("10.6.0.4/24"), PeerAddress: netip.MustParseAddr("10.6.0.3"),
					MTU: 1420, RoutingID: 100, Trusted: true, ResourceVersion: 1,
				}},
			},
			{
				ID: "node-b", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleExit},
				ListenIPs:     []netip.Addr{netip.MustParseAddr("198.51.100.11")},
				FailureDomain: "zone-b", Capacity: cluster.Capacity{MaxForwards: 100},
				FabricLinks: []cluster.FabricLink{{
					ID: "link-b-a", PeerNodeID: "node-a", Transport: spec.FabricDirectL3, Interface: "eth1",
					LocalAddress: netip.MustParsePrefix("10.6.0.3/24"), PeerAddress: netip.MustParseAddr("10.6.0.4"),
					MTU: 1420, RoutingID: 101, Trusted: true, ResourceVersion: 1,
				}},
			},
		},
	}
	if _, err := repository.ApplyClusterPlan(ctx, initialPlan, "owner:test"); err != nil {
		t.Fatal(err)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	controllerIdentity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	commands := &fakeNodeCommander{}
	server, err := New(repository, slog.New(slog.NewTextHandler(io.Discard, nil)), Config{
		SessionTTL: time.Hour, CookieSecure: false, ControllerPublicKey: securechannel.EncodePublicKey(controllerIdentity.Public),
		PublicEnrollmentAddress: "controller.example:8443", PublicControlAddress: "controller.example:9443",
		NodeInstallerURL: "https://downloads.example/l4way/install.sh", NodeReleaseURL: "https://downloads.example/l4way/l4way-test.tar.gz", NodeReleaseSigningPublicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		NodeCommands: commands,
	})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	ownerClient := testHTTPClient(t)
	loginResponse := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/auth/login", `{"username":"owner","password":"owner-password-for-management-test"}`, "")
	if loginResponse.status != http.StatusOK {
		t.Fatalf("Owner login status=%d body=%s", loginResponse.status, loginResponse.body)
	}
	ownerCSRF := cookieValue(t, ownerClient, httpServer.URL, csrfCookieName)
	if ownerCSRF == "" {
		t.Fatal("Owner CSRF cookie is empty")
	}
	initialForwards := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/forwards", "", "")
	if initialForwards.status != http.StatusOK || !bytes.Contains(initialForwards.body, []byte(`"items":[]`)) {
		t.Fatalf("new installation must not expose custom forwards: status=%d body=%s", initialForwards.status, initialForwards.body)
	}
	ownerSummary := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/summary", "", "")
	if ownerSummary.status != http.StatusOK || !bytes.Contains(ownerSummary.body, []byte(`"nodes_total":2`)) ||
		!bytes.Contains(ownerSummary.body, []byte(`"plan_revision":1`)) || !bytes.Contains(ownerSummary.body, []byte(`"allowed_actions"`)) {
		t.Fatalf("Owner summary status=%d body=%s", ownerSummary.status, ownerSummary.body)
	}
	installCommand := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/install-command", `{"node_id":"node-c","ttl_seconds":300}`, ownerCSRF)
	if installCommand.status != http.StatusCreated || !bytes.Contains(installCommand.body, []byte(`curl --fail`)) ||
		!bytes.Contains(installCommand.body, []byte(`bash -s -- agent --release-url`)) ||
		!bytes.Contains(installCommand.body, []byte(`--enable-fabric`)) || !bytes.Contains(installCommand.body, []byte(`"node_id":"node-c"`)) {
		t.Fatalf("node install command status=%d body=%s", installCommand.status, installCommand.body)
	}
	ownerNodes := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/nodes", "", "")
	if ownerNodes.status != http.StatusOK || !bytes.Contains(ownerNodes.body, []byte(`"id":"node-c"`)) {
		t.Fatalf("Owner node list status=%d body=%s", ownerNodes.status, ownerNodes.body)
	}
	invalidBind := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/nodes/node-a/configuration",
		`{"resource_version":1,"listen_ips":["203.0.113.77"]}`, ownerCSRF)
	if invalidBind.status != http.StatusBadRequest || !bytes.Contains(invalidBind.body, []byte(`"node_bind_address_not_observed"`)) {
		t.Fatalf("unobserved node bind address was accepted: status=%d body=%s", invalidBind.status, invalidBind.body)
	}
	protocolPolicy := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/nodes/node-a/protocol-blocks",
		`{"resource_version":1,"protocol_blocks":{"http":true,"https":true,"socks":true,"tls":true}}`, ownerCSRF)
	if protocolPolicy.status != http.StatusAccepted || !bytes.Contains(protocolPolicy.body, []byte(`"sync_status":"syncing"`)) {
		t.Fatalf("update node protocol policy status=%d body=%s", protocolPolicy.status, protocolPolicy.body)
	}
	protocolPolicyWhileSyncing := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/nodes/node-a/protocol-blocks",
		`{"resource_version":2,"protocol_blocks":{"http":true,"https":true,"socks":true,"tls":true}}`, ownerCSRF)
	if protocolPolicyWhileSyncing.status != http.StatusOK || !bytes.Contains(protocolPolicyWhileSyncing.body, []byte(`"sync_status":"syncing"`)) {
		t.Fatalf("unchanged syncing protocol policy was reported incorrectly: status=%d body=%s", protocolPolicyWhileSyncing.status, protocolPolicyWhileSyncing.body)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	policyPlan, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil || policyPlan.Plan.Nodes[0].ProtocolBlocks == nil || !policyPlan.Plan.Nodes[0].ProtocolBlocks.HTTP || !policyPlan.Plan.Nodes[0].ProtocolBlocks.HTTPS || !policyPlan.Plan.Nodes[0].ProtocolBlocks.SOCKS || !policyPlan.Plan.Nodes[0].ProtocolBlocks.TLS {
		t.Fatalf("node protocol policy was not persisted: %+v err=%v", policyPlan.Plan.Nodes[0].ProtocolBlocks, err)
	}
	policySnapshot, exists, err := repository.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists || !bytes.Contains(policySnapshot.DesiredStateJSON, []byte(`"protocol_blocks":{"http":true,"https":true,"socks":true,"tls":true}`)) || !bytes.Contains(policySnapshot.RequiredCapabilities, []byte(`"nft.protocol-block"`)) {
		t.Fatalf("node protocol policy snapshot is incomplete: exists=%v err=%v desired=%s capabilities=%s", exists, err, policySnapshot.DesiredStateJSON, policySnapshot.RequiredCapabilities)
	}
	ownerNodes = requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/nodes", "", "")
	if ownerNodes.status != http.StatusOK || !bytes.Contains(ownerNodes.body, []byte(`"protocol_blocks":{"http":true,"https":true,"socks":true,"tls":true}`)) {
		t.Fatalf("Owner node policy view status=%d body=%s", ownerNodes.status, ownerNodes.body)
	}
	revokedNode := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/node-c/revoke", `{}`, ownerCSRF)
	if revokedNode.status != http.StatusNoContent {
		t.Fatalf("revoke node status=%d body=%s", revokedNode.status, revokedNode.body)
	}
	reissueRevoked := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/install-command", `{"node_id":"node-c","ttl_seconds":300}`, ownerCSRF)
	if reissueRevoked.status != http.StatusConflict {
		t.Fatalf("reissue revoked node status=%d body=%s", reissueRevoked.status, reissueRevoked.body)
	}
	pendingInstall := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/install-command", `{"node_id":"node-d","ttl_seconds":300}`, ownerCSRF)
	if pendingInstall.status != http.StatusCreated {
		t.Fatalf("create pending node status=%d body=%s", pendingInstall.status, pendingInstall.body)
	}
	deletePending := requestJSON(t, ownerClient, http.MethodDelete, httpServer.URL+"/api/v1/nodes/node-d", "", ownerCSRF)
	if deletePending.status != http.StatusNoContent {
		t.Fatalf("delete pending node status=%d body=%s", deletePending.status, deletePending.body)
	}
	deleteEnrolled := requestJSON(t, ownerClient, http.MethodDelete, httpServer.URL+"/api/v1/nodes/node-a", "", ownerCSRF)
	if deleteEnrolled.status != http.StatusConflict {
		t.Fatalf("delete enrolled node status=%d body=%s", deleteEnrolled.status, deleteEnrolled.body)
	}

	missingCSRF := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/tenants", `{"id":"tenant-missing","name":"Missing","username":"missing","display_name":"Missing","password":"missing-password-value"}`, "")
	if missingCSRF.status != http.StatusForbidden {
		t.Fatalf("missing CSRF status=%d body=%s", missingCSRF.status, missingCSRF.body)
	}
	inlineTenant := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/tenants", `{
      "id":"tenant-inline","name":"Inline","username":"tenant-inline","display_name":"Inline",
      "password":"inline-password-for-management-test",
      "policy":{
        "allowed_protocols":["tcp"],"max_forwards":2,"ingress_rate_limit_bps":0,"egress_rate_limit_bps":0,
        "traffic_quota_bytes":0,"denied_target_cidrs":[]
      }
    }`, ownerCSRF)
	if inlineTenant.status != http.StatusCreated || !bytes.Contains(inlineTenant.body, []byte(`"max_forwards":2`)) {
		t.Fatalf("inline tenant policy status=%d body=%s", inlineTenant.status, inlineTenant.body)
	}
	defaultTargetPolicy := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/tenants", `{"id":"tenant-unscoped","name":"Unscoped","username":"unscoped","display_name":"Unscoped","password":"unscoped-password-for-management-test"}`, ownerCSRF)
	if defaultTargetPolicy.status != http.StatusCreated || bytes.Contains(defaultTargetPolicy.body, []byte(`"allowed_target_cidrs"`)) {
		t.Fatalf("tenant default target policy status=%d body=%s", defaultTargetPolicy.status, defaultTargetPolicy.body)
	}

	created := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/tenants", `{
	  "id":"tenant-a","name":"Tenant A","username":"tenant-a","display_name":"Tenant A","password":"tenant-password-for-management-test"
	}`, ownerCSRF)
	if created.status != http.StatusCreated {
		t.Fatalf("create tenant status=%d body=%s", created.status, created.body)
	}

	policyBody := `{
      "allowed_protocols":["tcp","udp"],"max_forwards":5,
      "ingress_rate_limit_bps":10000000,"egress_rate_limit_bps":20000000,"traffic_quota_bytes":1000000000,
	      "allow_private_targets":true,"denied_target_cidrs":["10.1.0.0/16"],"resource_version":1
    }`
	updated := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/tenants/tenant-a/policy", policyBody, ownerCSRF)
	if updated.status != http.StatusOK {
		t.Fatalf("update policy status=%d body=%s", updated.status, updated.body)
	}
	unobservedLine := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/lines", `{
	      "name":"Invalid bind","type":"direct","ingress_node_id":"node-a",
	      "bind_address":"198.51.100.12","access_host":"edge.example.com","port_start":11990,"port_end":11999,
	      "tenant_ids":["tenant-a"],"allow_new_forwards":true
	    }`, ownerCSRF)
	if unobservedLine.status != http.StatusBadRequest || !bytes.Contains(unobservedLine.body, []byte(`"line_bind_address_not_observed"`)) {
		t.Fatalf("line accepted a bind address not observed by its Agent: status=%d body=%s", unobservedLine.status, unobservedLine.body)
	}
	lineCreated := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/lines", `{
	      "name":"Tenant A relay","type":"relay","ingress_node_id":"node-a","exit_node_id":"node-b",
	      "listen_address":"198.51.100.10","port_start":12000,"port_end":12002,
	      "tenant_ids":["tenant-a"],"allow_new_forwards":true
	    }`, ownerCSRF)
	if lineCreated.status != http.StatusCreated {
		t.Fatalf("create relay line status=%d body=%s", lineCreated.status, lineCreated.body)
	}
	var createdLine struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(lineCreated.body, &createdLine); err != nil || createdLine.Data.ID == "" {
		t.Fatalf("decode created relay line: %v body=%s", err, lineCreated.body)
	}
	directLineCreated := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/lines", `{
	      "name":"Tenant A direct","type":"direct","ingress_node_id":"node-a",
	      "listen_address":"198.51.100.10","port_start":12003,"port_end":12005,
	      "tenant_ids":["tenant-a"],"allow_new_forwards":true
	    }`, ownerCSRF)
	if directLineCreated.status != http.StatusCreated {
		t.Fatalf("create direct line status=%d body=%s", directLineCreated.status, directLineCreated.body)
	}
	var createdDirectLine struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(directLineCreated.body, &createdDirectLine); err != nil || createdDirectLine.Data.ID == "" {
		t.Fatalf("decode created direct line: %v body=%s", err, directLineCreated.body)
	}

	tenantClient := testHTTPClient(t)
	tenantLogin := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/auth/login", `{"username":"tenant-a","password":"tenant-password-for-management-test"}`, "")
	if tenantLogin.status != http.StatusOK {
		t.Fatalf("Tenant login status=%d body=%s", tenantLogin.status, tenantLogin.body)
	}
	tenantCSRF := cookieValue(t, tenantClient, httpServer.URL, csrfCookieName)
	tenantSummary := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/summary", "", "")
	if tenantSummary.status != http.StatusOK || bytes.Contains(tenantSummary.body, []byte(`"nodes_total"`)) ||
		bytes.Contains(tenantSummary.body, []byte(`"tenants_total"`)) || bytes.Contains(tenantSummary.body, []byte(`"plan_revision"`)) {
		t.Fatalf("Tenant summary exposed Owner-only control-plane state: status=%d body=%s", tenantSummary.status, tenantSummary.body)
	}
	tenantNodePolicy := requestJSON(t, tenantClient, http.MethodPatch, httpServer.URL+"/api/v1/nodes/node-a/protocol-blocks",
		`{"resource_version":2,"protocol_blocks":{"http":false,"https":false,"socks":false,"tls":false}}`, tenantCSRF)
	if tenantNodePolicy.status != http.StatusForbidden {
		t.Fatalf("tenant changed node protocol policy status=%d body=%s", tenantNodePolicy.status, tenantNodePolicy.body)
	}
	tenantNodes := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/nodes", "", "")
	if tenantNodes.status != http.StatusForbidden {
		t.Fatalf("Tenant node list status=%d body=%s", tenantNodes.status, tenantNodes.body)
	}
	tenantUsage := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/usage?days=7", "", "")
	if tenantUsage.status != http.StatusOK || !bytes.Contains(tenantUsage.body, []byte(`"scope":"account"`)) || !bytes.Contains(tenantUsage.body, []byte(`"by_node":[]`)) || !bytes.Contains(tenantUsage.body, []byte(`"by_tenant":[]`)) ||
		bytes.Contains(tenantUsage.body, []byte(`"node-a"`)) || bytes.Contains(tenantUsage.body, []byte(`"node-b"`)) {
		t.Fatalf("tenant usage exposed node topology: status=%d body=%s", tenantUsage.status, tenantUsage.body)
	}

	listTenants := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/tenants", "", "")
	if listTenants.status != http.StatusForbidden {
		t.Fatalf("Tenant list status=%d body=%s", listTenants.status, listTenants.body)
	}
	getOwnPolicy := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/tenants/tenant-a/policy", "", "")
	if getOwnPolicy.status != http.StatusForbidden {
		t.Fatalf("Tenant own policy status=%d body=%s", getOwnPolicy.status, getOwnPolicy.body)
	}
	tenantPatch := requestJSON(t, tenantClient, http.MethodPatch, httpServer.URL+"/api/v1/tenants/tenant-a/policy", policyBody, tenantCSRF)
	if tenantPatch.status != http.StatusForbidden {
		t.Fatalf("Tenant policy update status=%d body=%s", tenantPatch.status, tenantPatch.body)
	}
	otherPolicy := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/tenants/other/policy", "", "")
	if otherPolicy.status != http.StatusForbidden {
		t.Fatalf("other tenant policy status=%d body=%s", otherPolicy.status, otherPolicy.body)
	}
	tenantLines := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/lines", "", "")
	if tenantLines.status != http.StatusOK || !bytes.Contains(tenantLines.body, []byte(`"name":"Tenant A relay"`)) || !bytes.Contains(tenantLines.body, []byte(`"name":"Tenant A direct"`)) ||
		bytes.Contains(tenantLines.body, []byte(`"ingress_node_id"`)) || bytes.Contains(tenantLines.body, []byte(`"exit_node_id"`)) || bytes.Contains(tenantLines.body, []byte(`"tenant_ids"`)) ||
		bytes.Contains(tenantLines.body, []byte(`"listen_address"`)) || bytes.Contains(tenantLines.body, []byte(`"port_start"`)) || bytes.Contains(tenantLines.body, []byte(`"port_end"`)) || bytes.Contains(tenantLines.body, []byte(`"type"`)) {
		t.Fatalf("tenant line view leaked topology or connection settings: status=%d body=%s", tenantLines.status, tenantLines.body)
	}
	missingLineForward := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", `{
      "protocols":["tcp"],"target":{"address":"10.2.0.5","port":443},"enabled":true
    }`, tenantCSRF)
	if missingLineForward.status != http.StatusBadRequest || !bytes.Contains(missingLineForward.body, []byte(`"line_required"`)) {
		t.Fatalf("tenant forward without a line was not rejected: status=%d body=%s", missingLineForward.status, missingLineForward.body)
	}
	forgedAdvancedForward := fmt.Sprintf(`{
	      "line_id":%q,"auto_port":true,"protocols":["tcp"],
	      "target":{"address":"10.2.0.5","port":443},"expires_at":"2027-01-01T00:00:00Z"
	    }`, createdLine.Data.ID)
	if response := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", forgedAdvancedForward, tenantCSRF); response.status != http.StatusForbidden || !bytes.Contains(response.body, []byte("由管理员管理")) {
		t.Fatalf("tenant could submit Owner-only create fields: status=%d body=%s", response.status, response.body)
	}
	relayUDPLocalTarget := fmt.Sprintf(`{
	      "line_id":%q,"auto_port":true,"protocols":["udp"],
	      "target":{"address":"198.51.100.11","port":443},"enabled":true
	    }`, createdLine.Data.ID)
	if response := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", relayUDPLocalTarget, tenantCSRF); response.status != http.StatusBadRequest || !bytes.Contains(response.body, []byte(`"relay_udp_local_target"`)) {
		t.Fatalf("relay UDP target on the exit node was not rejected: status=%d body=%s", response.status, response.body)
	}

	validForward := fmt.Sprintf(`{
	      "line_id":%q,"auto_port":true,"protocols":["tcp"],
	      "target":{"address":"10.2.0.5","port":443},"enabled":true
	    }`, createdLine.Data.ID)
	createdForward := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", validForward, tenantCSRF)
	if createdForward.status != http.StatusCreated || !bytes.Contains(createdForward.body, []byte(`"tenant_id":"tenant-a"`)) ||
		!bytes.Contains(createdForward.body, []byte(`"access_endpoint":{"address":"198.51.100.10","port":12000}`)) ||
		bytes.Contains(createdForward.body, []byte(`"listen"`)) || bytes.Contains(createdForward.body, []byte(`"bind_endpoint"`)) {
		t.Fatalf("create forward status=%d body=%s", createdForward.status, createdForward.body)
	}
	var createdEnvelope struct {
		Data struct {
			Forward struct {
				ID              string `json:"id"`
				ResourceVersion uint64 `json:"resource_version"`
				IngressNodeID   string `json:"ingress_node_id"`
				ExitNodeID      string `json:"exit_node_id"`
			} `json:"forward"`
		} `json:"data"`
	}
	if err := json.Unmarshal(createdForward.body, &createdEnvelope); err != nil || createdEnvelope.Data.Forward.ID == "" || createdEnvelope.Data.Forward.ResourceVersion != 1 ||
		createdEnvelope.Data.Forward.IngressNodeID != "" || createdEnvelope.Data.Forward.ExitNodeID != "" {
		t.Fatalf("decode created forward: %v body=%s", err, createdForward.body)
	}
	forwardID := createdEnvelope.Data.Forward.ID
	forgedAdvancedUpdate := `{
	      "protocols":["tcp"],"target":{"address":"10.2.0.5","port":443},
	      "expires_at":"2027-01-01T00:00:00Z","resource_version":1
	    }`
	if response := requestJSON(t, tenantClient, http.MethodPatch, httpServer.URL+"/api/v1/forwards/"+forwardID, forgedAdvancedUpdate, tenantCSRF); response.status != http.StatusForbidden || !bytes.Contains(response.body, []byte("由管理员管理")) {
		t.Fatalf("tenant could modify Owner-only forward fields: status=%d body=%s", response.status, response.body)
	}
	tcpCheck := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards/"+forwardID+"/tcp-check", "", tenantCSRF)
	if tcpCheck.status != http.StatusOK || !bytes.Contains(tcpCheck.body, []byte(`"reachable":true`)) || !bytes.Contains(tcpCheck.body, []byte(`"latency_ms":12.4`)) || bytes.Contains(tcpCheck.body, []byte(`"execution_node_id"`)) {
		t.Fatalf("TCP check status=%d body=%s", tcpCheck.status, tcpCheck.body)
	}
	if len(commands.calls) != 1 || commands.calls[0].nodeID != "node-b" || commands.calls[0].request.Kind != controlv1.NodeCommandKind_NODE_COMMAND_KIND_TCP_CHECK {
		t.Fatalf("unexpected TCP check command: %+v", commands.calls)
	}
	upgrade := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/node-a/upgrade", "", ownerCSRF)
	if upgrade.status != http.StatusAccepted || len(commands.calls) != 2 || commands.calls[1].request.Kind != controlv1.NodeCommandKind_NODE_COMMAND_KIND_AGENT_UPGRADE {
		t.Fatalf("upgrade status=%d body=%s calls=%+v", upgrade.status, upgrade.body, commands.calls)
	}
	managedPlan, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil || len(managedPlan.Plan.UserPolicies) != 1 ||
		len(managedPlan.Plan.ServiceCIDRs) != 1 || managedPlan.Plan.ServiceCIDRs[0].String() != "10.253.0.0/24" ||
		managedPlan.Plan.UserPolicies[0].UserID != "tenant-a" ||
		managedPlan.Plan.UserPolicies[0].RateLimit == nil ||
		managedPlan.Plan.UserPolicies[0].TrafficQuota == nil {
		t.Fatalf("tenant-wide limits were not synchronized into the cluster plan: %+v err=%v", managedPlan.Plan.UserPolicies, err)
	}

	deniedTarget := strings.Replace(validForward, `"10.2.0.5"`, `"10.1.2.3"`, 1)
	deniedForward := requestJSON(t, tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", deniedTarget, tenantCSRF)
	if deniedForward.status != http.StatusForbidden {
		t.Fatalf("denied target status=%d body=%s", deniedForward.status, deniedForward.body)
	}
	listedForwards := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/forwards", "", "")
	if listedForwards.status != http.StatusOK || !bytes.Contains(listedForwards.body, []byte(forwardID)) || bytes.Contains(listedForwards.body, []byte(`"ingress_node_id"`)) || bytes.Contains(listedForwards.body, []byte(`"exit_node_id"`)) || bytes.Contains(listedForwards.body, []byte(`"plan_revision"`)) {
		t.Fatalf("list forwards status=%d body=%s", listedForwards.status, listedForwards.body)
	}
	filteredForwards := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/forwards?limit=1&offset=0&protocol=tcp&search="+forwardID, "", "")
	if filteredForwards.status != http.StatusOK || !bytes.Contains(filteredForwards.body, []byte(`"total":1`)) || !bytes.Contains(filteredForwards.body, []byte(`"limit":1`)) || !bytes.Contains(filteredForwards.body, []byte(forwardID)) {
		t.Fatalf("filtered forwards status=%d body=%s", filteredForwards.status, filteredForwards.body)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	directForwardBody := fmt.Sprintf(`{
	      "line_id":%q,"auto_port":true,"protocols":["tcp","udp"],
	      "target":{"address":"10.3.0.5","port":8443},"enabled":true
	    }`, createdDirectLine.Data.ID)
	type concurrentForwardResult struct {
		response testResponse
		err      error
	}
	startDirectCreates := make(chan struct{})
	directCreates := make(chan concurrentForwardResult, 2)
	var directCreateGroup sync.WaitGroup
	for range 2 {
		directCreateGroup.Add(1)
		go func() {
			defer directCreateGroup.Done()
			<-startDirectCreates
			response, err := requestJSONResult(tenantClient, http.MethodPost, httpServer.URL+"/api/v1/forwards", directForwardBody, tenantCSRF)
			directCreates <- concurrentForwardResult{response: response, err: err}
		}()
	}
	close(startDirectCreates)
	directCreateGroup.Wait()
	close(directCreates)
	var successfulDirectCreates []testResponse
	for result := range directCreates {
		if result.err != nil {
			t.Fatal(result.err)
		}
		switch result.response.status {
		case http.StatusCreated:
			successfulDirectCreates = append(successfulDirectCreates, result.response)
		case http.StatusConflict:
			if !bytes.Contains(result.response.body, []byte(`"config_syncing"`)) {
				t.Fatalf("concurrent direct create failed for an unexpected reason: body=%s", result.response.body)
			}
		default:
			t.Fatalf("concurrent direct create status=%d body=%s", result.response.status, result.response.body)
		}
	}
	if len(successfulDirectCreates) != 1 {
		t.Fatalf("concurrent automatic allocation created %d forwards; expected exactly one before the previous rollout settles", len(successfulDirectCreates))
	}
	createdDirectForward := successfulDirectCreates[0]
	if createdDirectForward.status != http.StatusCreated || !bytes.Contains(createdDirectForward.body, []byte(`"access_endpoint":{"address":"198.51.100.10","port":12003}`)) ||
		bytes.Contains(createdDirectForward.body, []byte(`"listen"`)) || bytes.Contains(createdDirectForward.body, []byte(`"bind_endpoint"`)) ||
		bytes.Contains(createdDirectForward.body, []byte(`"ingress_node_id"`)) || bytes.Contains(createdDirectForward.body, []byte(`"path_mode"`)) {
		t.Fatalf("create direct line forward status=%d body=%s", createdDirectForward.status, createdDirectForward.body)
	}
	var directEnvelope struct {
		Data struct {
			Forward struct {
				ID string `json:"id"`
			} `json:"forward"`
		} `json:"data"`
	}
	if err := json.Unmarshal(createdDirectForward.body, &directEnvelope); err != nil || directEnvelope.Data.Forward.ID == "" {
		t.Fatalf("decode direct line forward: %v body=%s", err, createdDirectForward.body)
	}
	directForwardID := directEnvelope.Data.Forward.ID
	settleManagementRollout(t, repository, "default", "node-a")
	profilePlan, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil {
		t.Fatal(err)
	}
	nodeProfileUpdate := fmt.Sprintf(`{
	  "resource_version":%d,"allow_new_work":false,"roles":["exit"],
	  "listen_ips":["198.51.100.10"],"labels":{},"capacity":{"max_forwards":100}
	}`, profilePlan.Plan.Revision)
	profileResponse := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/nodes/node-a/configuration", nodeProfileUpdate, ownerCSRF)
	if profileResponse.status != http.StatusOK || !bytes.Contains(profileResponse.body, []byte(`"sync_status":"in_sync"`)) {
		t.Fatalf("in-use node admission profile remained locked: status=%d body=%s", profileResponse.status, profileResponse.body)
	}
	// PATCH must preserve every omitted field. In particular, changing the
	// public address must not clear tenant grants or alter node/port admission.
	lineAccessUpdate := `{"access_host":"relay.example.com","resource_version":1}`
	lineAccessResponse := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/lines/"+createdLine.Data.ID, lineAccessUpdate, ownerCSRF)
	if lineAccessResponse.status != http.StatusOK || !bytes.Contains(lineAccessResponse.body, []byte(`"access_host":"relay.example.com"`)) {
		t.Fatalf("client access address could not be edited independently: status=%d body=%s", lineAccessResponse.status, lineAccessResponse.body)
	}

	relayUDPLocalTargetUpdate := fmt.Sprintf(`{
	      "line_id":%q,"auto_port":false,"protocols":["tcp","udp"],
	      "target":{"address":"198.51.100.11","port":443},"enabled":true,"resource_version":1
	    }`, createdLine.Data.ID)
	if response := requestJSON(t, tenantClient, http.MethodPatch, httpServer.URL+"/api/v1/forwards/"+forwardID, relayUDPLocalTargetUpdate, tenantCSRF); response.status != http.StatusBadRequest || !bytes.Contains(response.body, []byte(`"relay_udp_local_target"`)) {
		t.Fatalf("relay forward update accepted an exit-local UDP target: status=%d body=%s", response.status, response.body)
	}

	updatedForwardBody := `{"listen":{"port":12001},"resource_version":1}`
	updatedForward := requestJSON(t, tenantClient, http.MethodPatch, httpServer.URL+"/api/v1/forwards/"+forwardID, updatedForwardBody, tenantCSRF)
	if updatedForward.status != http.StatusOK || !bytes.Contains(updatedForward.body, []byte(`"resource_version":2`)) ||
		!bytes.Contains(updatedForward.body, []byte(`"access_endpoint":{"address":"relay.example.com","port":12001}`)) ||
		!bytes.Contains(updatedForward.body, []byte(`"port_editable":true`)) {
		t.Fatalf("update forward status=%d body=%s", updatedForward.status, updatedForward.body)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	tightenedPolicy := strings.Replace(policyBody, `"denied_target_cidrs":["10.1.0.0/16"]`, `"denied_target_cidrs":["10.1.0.0/16","10.2.0.0/16"]`, 1)
	tightenedPolicy = strings.Replace(tightenedPolicy, `"resource_version":1`, `"resource_version":2`, 1)
	tightened := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/tenants/tenant-a/policy", tightenedPolicy, ownerCSRF)
	if tightened.status != http.StatusOK {
		t.Fatalf("tighten policy status=%d body=%s", tightened.status, tightened.body)
	}
	paused, err := repository.EnforceTenantForwardPolicies(ctx, "system:test", 10, time.Now().UTC())
	if err != nil || paused != 1 {
		t.Fatalf("enforce tightened policy paused=%d err=%v", paused, err)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	pausedPlan, err := repository.ActiveClusterPlan(ctx, "default")
	pausedIndex := forwardIndex(pausedPlan.Plan, forwardID)
	if err != nil || len(pausedPlan.Plan.Forwards) != 2 || pausedIndex < 0 || pausedPlan.Plan.Forwards[pausedIndex].Lifecycle != spec.LifecyclePaused || pausedPlan.Plan.Forwards[pausedIndex].ResourceVersion != 3 {
		t.Fatalf("policy enforcement did not pause forward: %+v err=%v", pausedPlan.Plan.Forwards, err)
	}

	deleting := requestJSON(t, tenantClient, http.MethodDelete, httpServer.URL+"/api/v1/forwards/"+forwardID+"?mode=force&resource_version=3", "", tenantCSRF)
	if deleting.status != http.StatusAccepted || !bytes.Contains(deleting.body, []byte(`"kind":"forward_cleanup"`)) ||
		!bytes.Contains(deleting.body, []byte(`"desired_status":"deleted"`)) || bytes.Contains(deleting.body, []byte(`"listen_address"`)) {
		t.Fatalf("delete forward status=%d body=%s", deleting.status, deleting.body)
	}
	activePlan, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil || len(activePlan.Plan.Forwards) != 1 || forwardIndex(activePlan.Plan, directForwardID) < 0 {
		t.Fatalf("immediate deletion did not remove active forward: %+v err=%v", activePlan.Plan.Forwards, err)
	}
	repeatedDelete := requestJSON(t, tenantClient, http.MethodDelete, httpServer.URL+"/api/v1/forwards/"+forwardID+"?mode=force&resource_version=3", "", tenantCSRF)
	if repeatedDelete.status != http.StatusAccepted || !bytes.Contains(repeatedDelete.body, []byte(`"idempotent":true`)) ||
		bytes.Contains(repeatedDelete.body, []byte(`"listen_address"`)) || bytes.Contains(repeatedDelete.body, []byte(`"plan_revision"`)) {
		t.Fatalf("repeated delete did not return the existing redacted operation: status=%d body=%s", repeatedDelete.status, repeatedDelete.body)
	}
	tenantOperations := requestJSON(t, tenantClient, http.MethodGet, httpServer.URL+"/api/v1/operations", "", "")
	if tenantOperations.status != http.StatusOK || !bytes.Contains(tenantOperations.body, []byte(`"kind":"forward_cleanup"`)) ||
		bytes.Contains(tenantOperations.body, []byte(`"listen_address"`)) || bytes.Contains(tenantOperations.body, []byte(`"node-a"`)) {
		t.Fatalf("tenant cleanup operation leaked topology: status=%d body=%s", tenantOperations.status, tenantOperations.body)
	}
	settleManagementCleanup(t, repository, "default")
	activePlan, err = repository.ActiveClusterPlan(ctx, "default")
	if err != nil || len(activePlan.Plan.Forwards) != 1 || forwardIndex(activePlan.Plan, directForwardID) < 0 {
		t.Fatalf("relay forward deletion changed retained forwards: %+v err=%v", activePlan.Plan.Forwards, err)
	}
	blockedByForward := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/node-a/uninstall", "", ownerCSRF)
	if blockedByForward.status != http.StatusConflict || !bytes.Contains(blockedByForward.body, []byte(`这个节点承载的全部转发`)) {
		t.Fatalf("node uninstall did not protect active forwards: status=%d body=%s", blockedByForward.status, blockedByForward.body)
	}
	deleteDirectForward := requestJSON(t, tenantClient, http.MethodDelete, httpServer.URL+"/api/v1/forwards/"+directForwardID+"?mode=force&resource_version=1", "", tenantCSRF)
	if deleteDirectForward.status != http.StatusAccepted {
		t.Fatalf("delete direct line forward status=%d body=%s", deleteDirectForward.status, deleteDirectForward.body)
	}
	settleManagementCleanup(t, repository, "default")
	remainingPlan, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil || len(remainingPlan.Plan.Forwards) != 0 {
		t.Fatalf("deleted line forwards remained in plan: %+v err=%v", remainingPlan.Plan.Forwards, err)
	}
	blockedByLine := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/node-a/revoke", `{}`, ownerCSRF)
	if blockedByLine.status != http.StatusConflict || !bytes.Contains(blockedByLine.body, []byte(`使用此节点的线路`)) {
		t.Fatalf("node revocation did not protect its line: status=%d body=%s", blockedByLine.status, blockedByLine.body)
	}
	deleteRelayLine := requestJSON(t, ownerClient, http.MethodDelete, httpServer.URL+"/api/v1/lines/"+createdLine.Data.ID+"?resource_version=2", "", ownerCSRF)
	if deleteRelayLine.status != http.StatusNoContent {
		t.Fatalf("delete unused relay line status=%d body=%s", deleteRelayLine.status, deleteRelayLine.body)
	}
	deleteDirectLine := requestJSON(t, ownerClient, http.MethodDelete, httpServer.URL+"/api/v1/lines/"+createdDirectLine.Data.ID+"?resource_version=1", "", ownerCSRF)
	if deleteDirectLine.status != http.StatusNoContent {
		t.Fatalf("delete unused direct line status=%d body=%s", deleteDirectLine.status, deleteDirectLine.body)
	}
	latestSnapshot, exists, err := repository.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists {
		t.Fatalf("read node-a snapshot before uninstall: exists=%v err=%v", exists, err)
	}
	if err := repository.RecordApplyResult(ctx, store.ApplyRecord{
		NodeID: "node-a", Generation: latestSnapshot.Generation, DesiredChecksum: latestSnapshot.DesiredChecksum,
		ProgramChecksum: strings.Repeat("d", 64), Status: "applied",
		ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatalf("ack node-a snapshot before uninstall: %v", err)
	}
	uninstallReady := make(chan testResponse, 1)
	go func() {
		uninstallReady <- requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/nodes/node-a/uninstall", "", ownerCSRF)
	}()
	removedFromPlan := false
	for attempt := 0; attempt < 100; attempt++ {
		retiringPlan, readErr := repository.ActiveClusterPlan(ctx, "default")
		if readErr != nil {
			t.Fatal(readErr)
		}
		if !planHasNode(retiringPlan.Plan, "node-a") {
			removedFromPlan = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !removedFromPlan {
		t.Fatal("uninstall did not remove the node from the active plan")
	}
	settleManagementRollout(t, repository, "default", "node-a")
	var uninstall testResponse
	select {
	case uninstall = <-uninstallReady:
	case <-time.After(5 * time.Second):
		t.Fatal("uninstall did not finish after the cleanup ACK")
	}
	if uninstall.status != http.StatusAccepted || len(commands.calls) != 3 || commands.calls[2].request.Kind != controlv1.NodeCommandKind_NODE_COMMAND_KIND_AGENT_UNINSTALL {
		t.Fatalf("uninstall status=%d body=%s calls=%+v", uninstall.status, uninstall.body, commands.calls)
	}
	retiredSnapshot, exists, err := repository.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists {
		t.Fatalf("retired snapshot exists=%v err=%v", exists, err)
	}
	retiredDesired, err := spec.DecodeDesiredJSON(retiredSnapshot.DesiredStateJSON)
	if err != nil || !retiredDesiredState(retiredDesired, "node-a") {
		t.Fatalf("retired desired state=%+v err=%v", retiredDesired, err)
	}
	nodesAfterUninstall, err := repository.ListNodes(ctx, 10, 0)
	var uninstalledNode *store.NodeSummary
	for index := range nodesAfterUninstall {
		if nodesAfterUninstall[index].ID == "node-a" {
			uninstalledNode = &nodesAfterUninstall[index]
			break
		}
	}
	if err != nil || uninstalledNode == nil || uninstalledNode.RevokedAt == nil {
		t.Fatalf("uninstalled node identity was not revoked: %+v err=%v", nodesAfterUninstall, err)
	}

	audit := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/audit?limit=100", "", "")
	if audit.status != http.StatusOK || !bytes.Contains(audit.body, []byte(`"total":`)) || !bytes.Contains(audit.body, []byte(`"resource_name":`)) || !bytes.Contains(audit.body, []byte(`"tenant.policy.update"`)) || !bytes.Contains(audit.body, []byte(`"node.protocol_blocks.update"`)) || !bytes.Contains(audit.body, []byte(`"authorization.denied"`)) || !bytes.Contains(audit.body, []byte(`"forward.tcp_check"`)) || !bytes.Contains(audit.body, []byte(`"node.upgrade"`)) || !bytes.Contains(audit.body, []byte(`"node.uninstall"`)) {
		t.Fatalf("audit status=%d body=%s", audit.status, audit.body)
	}
	filteredAudit := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/audit?limit=10&action=forward.tcp_check&result=success", "", "")
	if filteredAudit.status != http.StatusOK || !bytes.Contains(filteredAudit.body, []byte(`"total":1`)) || !bytes.Contains(filteredAudit.body, []byte(`"forward.tcp_check"`)) {
		t.Fatalf("filtered audit status=%d body=%s", filteredAudit.status, filteredAudit.body)
	}
	usageResponse := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/usage?days=7", "", "")
	if usageResponse.status != http.StatusOK || !bytes.Contains(usageResponse.body, []byte(`"scope":"platform"`)) || !bytes.Contains(usageResponse.body, []byte(`"range_days":7`)) ||
		!bytes.Contains(usageResponse.body, []byte(`"measurement"`)) || !bytes.Contains(usageResponse.body, []byte(`"by_line"`)) ||
		!bytes.Contains(usageResponse.body, []byte(`"by_node"`)) || !bytes.Contains(usageResponse.body, []byte(`"by_tenant"`)) {
		t.Fatalf("usage status=%d body=%s", usageResponse.status, usageResponse.body)
	}
	systemStatus := requestJSON(t, ownerClient, http.MethodGet, httpServer.URL+"/api/v1/system/status", "", "")
	if systemStatus.status != http.StatusOK || !bytes.Contains(systemStatus.body, []byte(`"Noise IK / X25519 / AES-256-GCM / SHA-256"`)) {
		t.Fatalf("system status=%d body=%s", systemStatus.status, systemStatus.body)
	}
	unconfiguredBackup := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/system/backup", `{}`, ownerCSRF)
	if unconfiguredBackup.status != http.StatusConflict {
		t.Fatalf("unconfigured backup status=%d body=%s", unconfiguredBackup.status, unconfiguredBackup.body)
	}
	partialTenantUpdate := requestJSON(t, ownerClient, http.MethodPatch, httpServer.URL+"/api/v1/tenants/tenant-a",
		`{"status":"disabled","resource_version":1}`, ownerCSRF)
	if partialTenantUpdate.status != http.StatusOK || !bytes.Contains(partialTenantUpdate.body, []byte(`"status":"disabled"`)) ||
		!bytes.Contains(partialTenantUpdate.body, []byte(`"username":"tenant-a"`)) {
		t.Fatalf("partial tenant update status=%d body=%s", partialTenantUpdate.status, partialTenantUpdate.body)
	}
	passwordChange := requestJSON(t, ownerClient, http.MethodPost, httpServer.URL+"/api/v1/auth/password",
		`{"current_password":"owner-password-for-management-test","new_password":"owner-replacement-password"}`, ownerCSRF)
	if passwordChange.status != http.StatusNoContent {
		t.Fatalf("password change status=%d body=%s", passwordChange.status, passwordChange.body)
	}
	relogin := requestJSON(t, testHTTPClient(t), http.MethodPost, httpServer.URL+"/api/v1/auth/login",
		`{"username":"owner","password":"owner-replacement-password"}`, "")
	if relogin.status != http.StatusOK {
		t.Fatalf("replacement password login status=%d body=%s", relogin.status, relogin.body)
	}
}

func TestValidHTTPSDownloadURL(t *testing.T) {
	tests := map[string]bool{
		"https://downloads.example/l4way/install.sh":                    true,
		"https://downloads.example/releases/l4way.tar.gz?token=opaque":  true,
		"http://downloads.example/l4way/install.sh":                     false,
		"https://user:password@downloads.example/l4way/install.sh":      false,
		"https://downloads.example/l4way/install.sh#fragment":           false,
		"https://downloads.example/l4way/install\\script.sh":            false,
		"https://downloads.example/l4way/install.sh' --malicious-flag":  false,
		"https://downloads.example/l4way/install.sh\nmalicious-command": false,
	}
	for value, expected := range tests {
		if actual := validHTTPSDownloadURL(value); actual != expected {
			t.Errorf("validHTTPSDownloadURL(%q)=%v, want %v", value, actual, expected)
		}
	}
}

func TestNodeHasCapabilityRequiresSignedReleaseSupport(t *testing.T) {
	legacyCapabilities, err := json.Marshal([]*controlv1.Capability{{Name: "agent.maintenance", Version: 1}})
	if err != nil {
		t.Fatal(err)
	}
	legacy := store.NodeSummary{Capabilities: legacyCapabilities}
	if nodeHasCapability(legacy, "agent.maintenance.signed-release", 1) {
		t.Fatal("legacy Agent was treated as supporting signed web upgrades")
	}

	currentCapabilities, err := json.Marshal(shared.DefaultCapabilities())
	if err != nil {
		t.Fatal(err)
	}
	current := store.NodeSummary{Capabilities: currentCapabilities}
	if !nodeHasCapability(current, "agent.maintenance.signed-release", 1) {
		t.Fatal("current Agent does not advertise signed web upgrade support")
	}
}

func TestChecksumURLForReleasePreservesQuery(t *testing.T) {
	actual := checksumURLForRelease("https://downloads.example/l4way/release.tar.gz?token=opaque")
	if actual != "https://downloads.example/l4way/release.tar.gz.sha256?token=opaque" {
		t.Fatalf("checksum URL=%q", actual)
	}
}

func TestNodeProfileDefaultsToSimpleNonHAMode(t *testing.T) {
	profile, err := nodeProfileFromInput("node-a", nodeConfigurationInput{
		ListenIPs: []string{"10.0.0.7"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !profile.Enabled || profile.FailureDomain != "default" || profile.Capacity.MaxForwards != 1000 ||
		len(profile.Roles) != 2 || profile.Roles[0] != cluster.RoleIngress || profile.Roles[1] != cluster.RoleExit {
		t.Fatalf("unexpected simple node defaults: %+v", profile)
	}
}

func TestResourceStateJSONIsFlatAndNeverUsesNullArrays(t *testing.T) {
	payload, err := json.Marshal(struct {
		ID string `json:"id"`
		ResourceState
	}{ID: "resource-a", ResourceState: newResourceState("active")})
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"desired_status":"active"`, `"sync_status":"in_sync"`, `"allowed_actions":[]`, `"blocked_reasons":[]`} {
		if !bytes.Contains(payload, []byte(expected)) {
			t.Fatalf("state master is not a flat stable JSON contract: %s", payload)
		}
	}
	if bytes.Contains(payload, []byte(`"ResourceState"`)) || bytes.Contains(payload, []byte(`null`)) {
		t.Fatalf("state master leaked an implementation wrapper or null collection: %s", payload)
	}
}

func TestCleanupStateUsesStableErrorCodeForUpgradeGuidance(t *testing.T) {
	ordinary := cleanupOperationViewFor(store.ForwardCleanupTask{
		ID: "cleanup-a", ForwardID: "forward-a", LineID: "line-a", Status: "failed",
		Nodes: []store.ForwardCleanupNode{{NodeID: "node-a", Status: "permanent_error", ErrorCode: "APPLY_ERROR_CODE_APPLY_FAILED"}},
	}, true)
	if !containsStateValue(ordinary.BlockedReasons, "cleanup_failed") || containsStateValue(ordinary.BlockedReasons, "agent_upgrade_required") {
		t.Fatalf("ordinary permanent cleanup failure was misclassified: %+v", ordinary.BlockedReasons)
	}
	upgrade := cleanupOperationViewFor(store.ForwardCleanupTask{
		ID: "cleanup-b", ForwardID: "forward-b", LineID: "line-b", Status: "failed",
		Nodes: []store.ForwardCleanupNode{{NodeID: "node-b", Status: "permanent_error", ErrorCode: "agent_upgrade_required"}},
	}, true)
	if !containsStateValue(upgrade.BlockedReasons, "cleanup_failed") || !containsStateValue(upgrade.BlockedReasons, "agent_upgrade_required") {
		t.Fatalf("Agent upgrade cleanup failure lost its stable reason: %+v", upgrade.BlockedReasons)
	}
}

func TestForwardStateDoesNotReportInSyncWhenRequiredNodeIsMissing(t *testing.T) {
	now := time.Now().UTC()
	server := &Server{config: Config{Now: func() time.Time { return now }, NodeOfflineAfter: 90 * time.Second}}
	view := forwardView{
		ID: "forward-a", TenantID: "owner", LineID: "line-a", IngressNodeID: "node-a", Lifecycle: spec.LifecycleActive,
		Listen: &spec.Endpoint{Address: netip.MustParseAddr("198.51.100.10"), Port: 8888}, ResourceState: newResourceState("active"),
	}
	runtime := newForwardRuntimeViewContext(now)
	runtime.placements[view.ID] = cluster.Placement{ForwardID: view.ID, IngressID: "node-a", PathMode: spec.PathDirect}
	runtime.lines[view.LineID] = store.TunnelTemplate{ID: view.LineID, Name: "Line A", AccessHost: "edge.example.com"}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/forwards/forward-a", nil)
	request = request.WithContext(context.WithValue(request.Context(), sessionContextKey, iam.Session{Account: iam.Account{Role: iam.RoleOwner}}))
	result := server.decorateForwardView(request, view, runtime)
	if result.SyncStatus != syncError || result.NodeStatus != "offline" || !containsStateValue(result.BlockedReasons, "required_node_unavailable") {
		t.Fatalf("missing required node was not projected as an error: %+v", result.ResourceState)
	}
}

func containsStateValue(values []string, expected string) bool {
	for _, value := range values {
		if value == expected {
			return true
		}
	}
	return false
}

func TestPlanWithoutNodeRemovesReciprocalFabricLinks(t *testing.T) {
	plan := cluster.Plan{Nodes: []cluster.Node{
		{ID: "node-a", FabricLinks: []cluster.FabricLink{{ID: "ab", PeerNodeID: "node-b"}}},
		{ID: "node-b", FabricLinks: []cluster.FabricLink{{ID: "ba", PeerNodeID: "node-a"}, {ID: "bc", PeerNodeID: "node-c"}}},
		{ID: "node-c", FabricLinks: []cluster.FabricLink{{ID: "cb", PeerNodeID: "node-b"}}},
	}}
	result, removed := planWithoutNode(plan, "node-a")
	if !removed || len(result.Nodes) != 2 || result.Nodes[0].ID != "node-b" || len(result.Nodes[0].FabricLinks) != 1 || result.Nodes[0].FabricLinks[0].PeerNodeID != "node-c" {
		t.Fatalf("unexpected detached plan: %+v", result.Nodes)
	}
	if len(plan.Nodes) != 3 || len(plan.Nodes[1].FabricLinks) != 2 {
		t.Fatal("planWithoutNode mutated its input")
	}
}

func planHasNode(plan cluster.Plan, nodeID string) bool {
	for _, node := range plan.Nodes {
		if node.ID == nodeID {
			return true
		}
	}
	return false
}

func settleManagementCleanup(t *testing.T, repository *store.Store, planID string) {
	t.Helper()
	for attempt := 0; attempt < 8; attempt++ {
		tasks, err := repository.ListForwardCleanupTasks(context.Background(), planID, "")
		if err != nil {
			t.Fatal(err)
		}
		pending := false
		for _, task := range tasks {
			pending = pending || task.Status != "completed" && task.Status != "abandoned"
		}
		if !pending {
			return
		}
		record, err := repository.ActiveClusterPlan(context.Background(), planID)
		if err != nil {
			t.Fatal(err)
		}
		for _, node := range record.Plan.Nodes {
			snapshot, exists, err := repository.LatestSnapshot(context.Background(), node.ID)
			if err != nil {
				t.Fatal(err)
			}
			if !exists {
				continue
			}
			desired, err := spec.DecodeDesiredJSON(snapshot.DesiredStateJSON)
			if err != nil {
				t.Fatal(err)
			}
			if len(desired.CleanupTasks) == 0 {
				continue
			}
			if err := repository.RecordApplyResult(context.Background(), store.ApplyRecord{
				NodeID: node.ID, Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
				ProgramChecksum: strings.Repeat("c", 64), Status: "applied",
				ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Fatalf("forward cleanup did not settle")
}

func settleManagementRollout(t *testing.T, repository *store.Store, planID, retiredOrPrimaryNodeID string) {
	t.Helper()
	history := make([]string, 0, 12)
	for attempt := 0; attempt < 12; attempt++ {
		status, err := repository.ClusterStatus(context.Background(), planID)
		if err != nil {
			t.Fatal(err)
		}
		history = append(history, fmt.Sprintf("%d:%d:%s/%s", status.LatestRolloutID, status.LatestRolloutStage, status.LatestRollout, status.LatestRolloutPhase))
		switch status.LatestRollout {
		case "", "completed", "rolled_back":
			published, err := repository.ReconcileClusterPlans(context.Background(), "test-worker", 10, time.Now().UTC().Add(time.Minute))
			if err != nil {
				t.Fatal(err)
			}
			if published == 0 {
				return
			}
			continue
		case "failed":
			t.Fatalf("cluster rollout failed: %+v", status)
		}
		record, err := repository.ActiveClusterPlan(context.Background(), planID)
		if err != nil {
			t.Fatal(err)
		}
		nodeIDs := make([]string, 0, len(record.Plan.Nodes)+1)
		seenNodeIDs := make(map[string]bool, len(record.Plan.Nodes)+1)
		for _, node := range record.Plan.Nodes {
			if !seenNodeIDs[node.ID] {
				seenNodeIDs[node.ID] = true
				nodeIDs = append(nodeIDs, node.ID)
			}
		}
		if retiredOrPrimaryNodeID != "" && !seenNodeIDs[retiredOrPrimaryNodeID] {
			nodeIDs = append(nodeIDs, retiredOrPrimaryNodeID)
		}
		for _, nodeID := range nodeIDs {
			snapshot, exists, err := repository.LatestSnapshot(context.Background(), nodeID)
			if err != nil {
				t.Fatalf("read node %s latest snapshot: %v", nodeID, err)
			}
			if !exists {
				continue
			}
			if err := repository.RecordApplyResult(context.Background(), store.ApplyRecord{
				NodeID: nodeID, Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
				ProgramChecksum: strings.Repeat("d", 64), Status: "applied",
				ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := repository.AdvanceClusterRollouts(context.Background(), "test-worker", 10, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
	}
	t.Fatalf("cluster rollout did not settle: %s", strings.Join(history, ", "))
}

type testResponse struct {
	status int
	body   []byte
}

func testHTTPClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar, Timeout: 10 * time.Second}
}

func requestJSON(t *testing.T, client *http.Client, method, url, body, csrf string) testResponse {
	t.Helper()
	response, err := requestJSONResult(client, method, url, body, csrf)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func requestJSONResult(client *http.Client, method, url, body, csrf string) (testResponse, error) {
	var reader io.Reader
	if body != "" {
		reader = bytes.NewBufferString(body)
	}
	request, err := http.NewRequest(method, url, reader)
	if err != nil {
		return testResponse{}, err
	}
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if csrf != "" {
		request.Header.Set(csrfHeaderName, csrf)
	}
	response, err := client.Do(request)
	if err != nil {
		return testResponse{}, err
	}
	defer response.Body.Close()
	encoded, err := io.ReadAll(response.Body)
	if err != nil {
		return testResponse{}, err
	}
	if len(encoded) != 0 && response.StatusCode != http.StatusNoContent {
		var value any
		if err := json.Unmarshal(encoded, &value); err != nil {
			return testResponse{}, fmt.Errorf("response is not JSON: %s", encoded)
		}
	}
	return testResponse{status: response.StatusCode, body: encoded}, nil
}

func cookieValue(t *testing.T, client *http.Client, rawURL, name string) string {
	t.Helper()
	request, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, cookie := range client.Jar.Cookies(request.URL) {
		if cookie.Name == name {
			return cookie.Value
		}
	}
	t.Fatalf("cookie %s was not found", name)
	return ""
}

func TestSystemBackupDownload(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	repository, err := store.Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	ownerHash, err := iam.HashPassword("owner-password-for-backup-test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CreateOwner(ctx, "owner", "Owner", ownerHash); err != nil {
		t.Fatal(err)
	}
	backupDirectory := t.TempDir()
	backupCalls := 0
	server, err := New(repository, slog.New(slog.NewTextHandler(io.Discard, nil)), Config{
		SessionTTL: time.Hour, CookieSecure: false, BackupDirectory: backupDirectory,
		Backup: func(_ context.Context, path string) error {
			backupCalls++
			return os.WriteFile(path, []byte("controller-backup-test"), 0o600)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	client := testHTTPClient(t)
	login := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/auth/login", `{"username":"owner","password":"owner-password-for-backup-test"}`, "")
	if login.status != http.StatusOK {
		t.Fatalf("login status=%d body=%s", login.status, login.body)
	}
	csrf := cookieValue(t, client, httpServer.URL, csrfCookieName)
	missing := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/system/backup/download", "", csrf)
	if missing.status != http.StatusNotFound || !strings.Contains(string(missing.body), "backup_not_found") {
		t.Fatalf("missing backup download status=%d body=%s", missing.status, missing.body)
	}
	create := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/system/backup", `{}`, csrf)
	if create.status != http.StatusCreated {
		t.Fatalf("create backup status=%d body=%s", create.status, create.body)
	}
	request, err := http.NewRequest(http.MethodPost, httpServer.URL+"/api/v1/system/backup/download", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(csrfHeaderName, csrf)
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK || string(body) != "controller-backup-test" {
		t.Fatalf("download status=%d body=%q", response.StatusCode, body)
	}
	if backupCalls != 1 {
		t.Fatalf("backup function called %d times; download must reuse the latest backup", backupCalls)
	}
	if response.Header.Get("Content-Type") != "application/gzip" ||
		!strings.Contains(response.Header.Get("Content-Disposition"), ".tar.gz") ||
		response.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("download headers=%v", response.Header)
	}
}

func TestSourceIPRequiresExplicitTrustedProxyConfiguration(t *testing.T) {
	loopback := httptest.NewRequest(http.MethodGet, "http://controller.test/", nil)
	loopback.RemoteAddr = "127.0.0.1:43210"
	loopback.Header.Set("X-Forwarded-For", "203.0.113.44, 127.0.0.1")
	if actual := sourceIPWithTrustedProxy(loopback, false); actual != "127.0.0.1" {
		t.Fatalf("default source IP should ignore forwarding headers, got %q", actual)
	}
	if actual := sourceIPWithTrustedProxy(loopback, true); actual != "203.0.113.44" {
		t.Fatalf("trusted loopback proxy source IP = %q", actual)
	}

	untrusted := httptest.NewRequest(http.MethodGet, "http://controller.test/", nil)
	untrusted.RemoteAddr = "198.51.100.20:43210"
	untrusted.Header.Set("X-Forwarded-For", "203.0.113.44")
	if actual := sourceIPWithTrustedProxy(untrusted, true); actual != "198.51.100.20" {
		t.Fatalf("untrusted forwarded source IP = %q", actual)
	}
}

func TestLoginLimiterBoundsDistinctSourceWindowsAndExpiresThem(t *testing.T) {
	var limiter loginLimiter
	now := time.Now().UTC()
	for index := 0; index < maxLoginIPWindows; index++ {
		if !limiter.allow(fmt.Sprintf("198.51.%d.%d", index/256, index%256), now) {
			t.Fatalf("source %d was rejected before the limiter reached its bound", index)
		}
	}
	if limiter.allow("203.0.113.250", now) {
		t.Fatal("new source was accepted after the distinct-source bound was reached")
	}
	if !limiter.allow("203.0.113.250", now.Add(loginWindowTTL+time.Second)) {
		t.Fatal("expired source windows were not released")
	}
}
