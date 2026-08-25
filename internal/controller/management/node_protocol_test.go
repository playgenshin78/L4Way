package management

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"l4way.local/l4way/internal/cluster"
	shared "l4way.local/l4way/internal/control"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/spec"
)

func TestProtocolPolicyCanBeSavedForCompatibleOfflineNode(t *testing.T) {
	ctx := context.Background()
	repository, err := store.Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.EnsurePendingNode(ctx, "node-a"); err != nil {
		t.Fatal(err)
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	schemas, _ := json.Marshal(spec.SupportedSchemaVersions())
	observed, _ := json.Marshal([]store.ObservedAddress{{
		Address: "198.51.100.10", InterfaceName: "eth0", Scope: "public", DefaultRoute: true,
	}})
	helloAt := time.Now().UTC()
	if err := repository.RecordHello(ctx, store.HelloRecord{
		NodeID: "node-a", AgentVersion: "2.0-test", Capabilities: capabilities,
		SupportedSchemas: schemas, ObservedAddresses: observed, ObservedAt: helloAt,
	}); err != nil {
		t.Fatal(err)
	}
	plan := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "default", Revision: 1, NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{{
			ID: "node-a", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleIngress, cluster.RoleExit},
			ListenIPs: []netip.Addr{netip.MustParseAddr("198.51.100.10")}, FailureDomain: "default",
			Capacity: cluster.Capacity{MaxForwards: 1000},
		}},
	}
	if _, err := repository.ApplyClusterPlan(ctx, plan, "owner:test"); err != nil {
		t.Fatal(err)
	}
	settleManagementRollout(t, repository, "default", "node-a")
	// settleManagementRollout records a fresh ACK and therefore refreshes the
	// node heartbeat. Advance the injected management clock so the fixture is
	// deterministically offline without mutating store internals.
	now := helloAt.Add(10 * time.Minute)

	server, err := New(repository, slog.New(slog.NewTextHandler(io.Discard, nil)), Config{
		PlanID: "default", Now: func() time.Time { return now }, NodeOfflineAfter: 90 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	nodes, err := server.listAllNodes(ctx)
	if err != nil || len(nodes) != 1 || server.nodeOnline(nodes[0], now) {
		t.Fatalf("test node must be compatible but offline: nodes=%+v err=%v", nodes, err)
	}
	ownerSession := iam.Session{Account: iam.Account{Username: "owner", Role: iam.RoleOwner, Status: iam.StatusActive}}
	listRequest := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	listRequest = listRequest.WithContext(context.WithValue(listRequest.Context(), sessionContextKey, ownerSession))
	listResponse := httptest.NewRecorder()
	server.handleListNodes(listResponse, listRequest)
	if listResponse.Code != http.StatusOK || !strings.Contains(listResponse.Body.String(), `"edit_protocol_policy"`) {
		t.Fatalf("state master did not allow durable policy editing for an offline compatible Agent: status=%d body=%s", listResponse.Code, listResponse.Body.String())
	}

	request := httptest.NewRequest(http.MethodPatch, "/api/v1/nodes/node-a/protocol-blocks", strings.NewReader(
		`{"resource_version":1,"protocol_blocks":{"http":true,"https":true,"socks":false,"tls":true}}`,
	))
	request.SetPathValue("nodeID", "node-a")
	request = request.WithContext(context.WithValue(request.Context(), sessionContextKey, ownerSession))
	response := httptest.NewRecorder()
	server.handleUpdateNodeProtocolBlocks(response, request)
	if response.Code != http.StatusAccepted || !strings.Contains(response.Body.String(), `"sync_status":"syncing"`) ||
		!strings.Contains(response.Body.String(), `"applied":{}`) {
		t.Fatalf("offline desired policy was not accepted: status=%d body=%s", response.Code, response.Body.String())
	}
	updated, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil {
		t.Fatal(err)
	}
	policy := updated.Plan.Nodes[0].ProtocolBlocks
	if policy == nil || !policy.HTTP || !policy.HTTPS || policy.SOCKS || !policy.TLS {
		t.Fatalf("offline desired policy was not persisted atomically: %+v", policy)
	}
}
