package management

import (
	"context"

	"l4way.local/l4way/internal/controller/store"
)

// ResourceState is the single public state template shared by Nodes, Lines,
// Forwards and durable Operations. Each axis answers one question only:
//
//   - desired_status: what the operator asked the resource to be
//   - sync_status: whether every required Agent confirmed that intent
//   - node_status: availability of the node or nodes carrying the resource
//   - reachability: an explicit data-path probe result, never inferred from a heartbeat
//   - operation_status: progress of the current management operation
//   - allowed_actions / blocked_reasons: authoritative server-side affordances
//
// Keeping these fields in one embedded type prevents each endpoint from
// inventing a subtly different definition of "online", "synced" or "done".
type ResourceState struct {
	DesiredStatus   string   `json:"desired_status"`
	SyncStatus      string   `json:"sync_status"`
	NodeStatus      string   `json:"node_status"`
	Reachability    string   `json:"reachability"`
	OperationStatus string   `json:"operation_status"`
	AllowedActions  []string `json:"allowed_actions"`
	BlockedReasons  []string `json:"blocked_reasons"`
}

const (
	stateUnknown       = "unknown"
	stateNotApplicable = "not_applicable"

	syncInSync       = "in_sync"
	syncSyncing      = "syncing"
	syncError        = "error"
	syncNotConfirmed = "not_confirmed"

	operationReady           = "ready"
	operationSyncing         = "syncing"
	operationCleaning        = "cleaning"
	operationDraining        = "draining"
	operationCompleted       = "completed"
	operationFailed          = "failed"
	operationAbandoned       = "abandoned"
	operationUpgradeRequired = "upgrade_required"
	operationRevoked         = "revoked"
)

func newResourceState(desired string) ResourceState {
	return ResourceState{
		DesiredStatus: desired, SyncStatus: syncInSync, NodeStatus: stateUnknown,
		Reachability: stateUnknown, OperationStatus: operationReady,
		AllowedActions: []string{}, BlockedReasons: []string{},
	}
}

func (s *ResourceState) allow(actions ...string) {
	s.AllowedActions = appendUniqueStateValues(s.AllowedActions, actions...)
}

func (s *ResourceState) block(reasons ...string) {
	s.BlockedReasons = appendUniqueStateValues(s.BlockedReasons, reasons...)
}

func (s *ResourceState) disallow(actions ...string) {
	blocked := make(map[string]struct{}, len(actions))
	for _, action := range actions {
		blocked[action] = struct{}{}
	}
	kept := s.AllowedActions[:0]
	for _, action := range s.AllowedActions {
		if _, remove := blocked[action]; !remove {
			kept = append(kept, action)
		}
	}
	s.AllowedActions = kept
}

// markProjectionUnavailable keeps a successful mutation successful while
// making it impossible for a partial post-commit read to masquerade as an
// authoritative in-sync projection. Read-only endpoints still fail the whole
// request because they have no committed mutation to preserve for the caller.
func (s *ResourceState) markProjectionUnavailable() {
	s.SyncStatus = syncError
	s.NodeStatus = stateUnknown
	s.Reachability = stateUnknown
	s.OperationStatus = operationFailed
	s.block("state_projection_unavailable")
}

func rolloutBlocksPlanMutation(status string) bool {
	switch status {
	case "publishing", "awaiting_ack", "baking", "rollback_pending", "rolling_back":
		return true
	default:
		return false
	}
}

func appendUniqueStateValues(existing []string, values ...string) []string {
	seen := make(map[string]struct{}, len(existing)+len(values))
	result := make([]string, 0, len(existing)+len(values))
	for _, value := range append(existing, values...) {
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

// listAllNodes is used by authoritative state projections and dependency
// checks. Repository pagination is intentionally retained at the storage
// boundary, but no public state may silently omit nodes after the first page.
func (s *Server) listAllNodes(ctx context.Context) ([]store.NodeSummary, error) {
	const pageSize = 500
	result := make([]store.NodeSummary, 0, pageSize)
	for offset := 0; ; offset += pageSize {
		page, err := s.repository.ListNodes(ctx, pageSize, offset)
		if err != nil {
			return nil, err
		}
		result = append(result, page...)
		if len(page) < pageSize {
			return result, nil
		}
	}
}
