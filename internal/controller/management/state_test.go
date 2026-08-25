package management

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"l4way.local/l4way/internal/controller/store"
)

type stateProjectionRepository struct {
	Repository
	nodes     []store.NodeSummary
	nodeErr   error
	status    store.ClusterStatus
	statusErr error
	lines     []store.TunnelTemplate
	lineErr   error
}

func (r stateProjectionRepository) ListNodes(_ context.Context, limit, offset int) ([]store.NodeSummary, error) {
	if r.nodeErr != nil {
		return nil, r.nodeErr
	}
	if offset >= len(r.nodes) {
		return []store.NodeSummary{}, nil
	}
	end := offset + limit
	if end > len(r.nodes) {
		end = len(r.nodes)
	}
	return append([]store.NodeSummary(nil), r.nodes[offset:end]...), nil
}

func (r stateProjectionRepository) ClusterStatus(context.Context, string) (store.ClusterStatus, error) {
	return r.status, r.statusErr
}

func (r stateProjectionRepository) ListTunnelTemplates(context.Context, string) ([]store.TunnelTemplate, error) {
	return append([]store.TunnelTemplate(nil), r.lines...), r.lineErr
}

func TestListAllNodesDoesNotTruncateStateProjection(t *testing.T) {
	nodes := make([]store.NodeSummary, 1_201)
	for index := range nodes {
		nodes[index].ID = fmt.Sprintf("node-%04d", index)
	}
	server := &Server{repository: stateProjectionRepository{nodes: nodes}}

	got, err := server.listAllNodes(context.Background())
	if err != nil {
		t.Fatalf("list all nodes: %v", err)
	}
	if len(got) != len(nodes) {
		t.Fatalf("expected %d nodes, got %d", len(nodes), len(got))
	}
	if got[0].ID != nodes[0].ID || got[len(got)-1].ID != nodes[len(nodes)-1].ID {
		t.Fatalf("pagination changed node ordering: first=%q last=%q", got[0].ID, got[len(got)-1].ID)
	}
}

func TestForwardRuntimeContextPropagatesAuthoritativeStateErrors(t *testing.T) {
	sentinel := errors.New("state unavailable")
	tests := []struct {
		name       string
		repository stateProjectionRepository
		want       string
	}{
		{name: "nodes", repository: stateProjectionRepository{nodeErr: sentinel}, want: "list nodes"},
		{name: "placements", repository: stateProjectionRepository{statusErr: sentinel}, want: "read cluster placements"},
		{name: "lines", repository: stateProjectionRepository{lineErr: sentinel}, want: "list lines"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			server := &Server{
				repository: test.repository,
				config:     Config{PlanID: "default", Now: func() time.Time { return time.Unix(1, 0).UTC() }},
			}
			_, err := server.forwardRuntimeContext(context.Background())
			if !errors.Is(err, sentinel) {
				t.Fatalf("expected wrapped sentinel error, got %v", err)
			}
			if !strings.Contains(err.Error(), test.want) {
				t.Fatalf("expected error context %q, got %q", test.want, err.Error())
			}
		})
	}
}

func TestCleanupOperationProjectsAgentUpgradeAsTerminalState(t *testing.T) {
	view := cleanupOperationViewFor(store.ForwardCleanupTask{
		ID: "cleanup-upgrade", ForwardID: "forward-a", LineID: "line-a", Mode: "force", Status: "failed",
		Nodes: []store.ForwardCleanupNode{{NodeID: "node-a", Status: "permanent_error", ErrorCode: "agent_upgrade_required"}},
	}, true)

	if view.OperationStatus != operationUpgradeRequired {
		t.Fatalf("operation status=%q, want %q", view.OperationStatus, operationUpgradeRequired)
	}
	if !containsStateValue(view.BlockedReasons, "agent_upgrade_required") {
		t.Fatalf("blocked reasons=%v, want agent_upgrade_required", view.BlockedReasons)
	}
}
