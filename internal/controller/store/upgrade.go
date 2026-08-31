package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// UpgradeAgent is the minimum legacy-compatible node information needed to
// gate a Controller schema upgrade. The query deliberately uses only columns
// present since the first public release, so a new binary can inspect an old
// database before running migrations.
type UpgradeAgent struct {
	NodeID       string     `json:"node_id"`
	AgentVersion string     `json:"agent_version"`
	LastSeenAt   *time.Time `json:"last_seen_at,omitempty"`
}

func (s *Store) UpgradeAgents(ctx context.Context) ([]UpgradeAgent, error) {
	rows, err := s.pool.Query(ctx, `
SELECT n.id,n.agent_version,n.last_seen_at
FROM nodes n
WHERE n.revoked_at IS NULL
  AND EXISTS (
    SELECT 1 FROM node_keys k
    WHERE k.node_id=n.id AND k.revoked_at IS NULL
  )
ORDER BY n.id`)
	if err != nil {
		return nil, fmt.Errorf("list enrolled Agents for upgrade: %w", err)
	}
	defer rows.Close()
	result := make([]UpgradeAgent, 0)
	for rows.Next() {
		var agent UpgradeAgent
		var version sql.NullString
		var lastSeen sql.NullTime
		if err := rows.Scan(&agent.NodeID, &version, &lastSeen); err != nil {
			return nil, fmt.Errorf("scan enrolled Agent for upgrade: %w", err)
		}
		agent.AgentVersion = version.String
		if lastSeen.Valid {
			value := lastSeen.Time.UTC()
			agent.LastSeenAt = &value
		}
		result = append(result, agent)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate enrolled Agents for upgrade: %w", err)
	}
	return result, nil
}
