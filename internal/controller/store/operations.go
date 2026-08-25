package store

import (
	"context"
	"fmt"
	"time"
)

// ClusterRolloutOperation is the durable, topology-free projection used by
// the management UI after a page refresh. Placement details remain available
// only through the Owner CLI/status path.
type ClusterRolloutOperation struct {
	ID             int64      `json:"id"`
	PlanID         string     `json:"plan_id"`
	Revision       uint64     `json:"revision"`
	Action         string     `json:"action"`
	Status         string     `json:"status"`
	CurrentStage   int        `json:"current_stage"`
	Wave           string     `json:"wave,omitempty"`
	Phase          string     `json:"phase,omitempty"`
	PendingNodes   int        `json:"pending_nodes"`
	AppliedNodes   int        `json:"applied_nodes"`
	FailedNodes    int        `json:"failed_nodes"`
	FailureMessage string     `json:"failure_message,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
	CompletedAt    *time.Time `json:"completed_at,omitempty"`
}

func (s *Store) ListClusterRolloutOperations(ctx context.Context, planID string, limit int) ([]ClusterRolloutOperation, error) {
	if limit < 1 || limit > 500 {
		return nil, fmt.Errorf("rollout operation limit must be between 1 and 500")
	}
	rows, err := s.pool.Query(ctx, `
SELECT r.id,r.plan_id,r.revision,r.action,r.status,r.current_stage,
       COALESCE(s.wave,''),COALESCE(s.phase,''),
       COALESCE((SELECT count(*) FROM cluster_rollout_nodes n WHERE n.rollout_id=r.id AND n.status IN ('queued','pending')),0),
       COALESCE((SELECT count(*) FROM cluster_rollout_nodes n WHERE n.rollout_id=r.id AND n.status='applied'),0),
       COALESCE((SELECT count(*) FROM cluster_rollout_nodes n WHERE n.rollout_id=r.id AND n.status IN ('retryable_error','permanent_error')),0),
       r.failure_message,r.created_at,r.completed_at
FROM cluster_rollouts r
LEFT JOIN cluster_rollout_stages s ON s.rollout_id=r.id AND s.stage_order=r.current_stage
WHERE r.plan_id=$1
ORDER BY r.id DESC
LIMIT $2`, planID, limit)
	if err != nil {
		return nil, fmt.Errorf("list cluster rollout operations: %w", err)
	}
	defer rows.Close()
	result := make([]ClusterRolloutOperation, 0)
	for rows.Next() {
		var operation ClusterRolloutOperation
		var revision int64
		if err := rows.Scan(&operation.ID, &operation.PlanID, &revision, &operation.Action, &operation.Status, &operation.CurrentStage,
			&operation.Wave, &operation.Phase, &operation.PendingNodes, &operation.AppliedNodes, &operation.FailedNodes,
			&operation.FailureMessage, &operation.CreatedAt, &operation.CompletedAt); err != nil {
			return nil, fmt.Errorf("scan cluster rollout operation: %w", err)
		}
		operation.Revision = uint64(revision)
		result = append(result, operation)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate cluster rollout operations: %w", err)
	}
	return result, nil
}
