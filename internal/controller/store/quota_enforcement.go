package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/spec"
)

// EnforceTrafficQuotas makes lifetime quotas durable in the cluster plan and
// evaluates monthly account quotas at the Controller. Monthly pauses carry a
// UTC period marker so they are automatically released only when a new month
// starts; all other pauses still require an explicit operator decision.
func (s *Store) EnforceTrafficQuotas(ctx context.Context, actor string, limit int, now time.Time) (int, error) {
	if err := validateActor(actor); err != nil {
		return 0, err
	}
	if limit < 1 || limit > 100 {
		return 0, errors.New("traffic quota enforcement limit must be between 1 and 100")
	}
	rows, err := s.pool.Query(ctx, `
SELECT p.id
FROM cluster_plans p
WHERE p.paused_at IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM cluster_rollouts r
      WHERE r.plan_id=p.id AND r.status IN ('publishing','awaiting_ack','baking','rollback_pending','rolling_back')
  )
ORDER BY p.id
LIMIT $1`, limit)
	if err != nil {
		return 0, fmt.Errorf("list plans for traffic quota enforcement: %w", err)
	}
	var planIDs []string
	for rows.Next() {
		var planID string
		if err := rows.Scan(&planID); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan traffic quota plan: %w", err)
		}
		planIDs = append(planIDs, planID)
	}
	if err := rows.Close(); err != nil {
		return 0, fmt.Errorf("close traffic quota plans: %w", err)
	}
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("iterate traffic quota plans: %w", err)
	}

	paused := 0
	for _, planID := range planIDs {
		record, err := s.ActiveClusterPlan(ctx, planID)
		if err != nil {
			return paused, err
		}
		plan := record.Plan.Canonical()

		type exceededQuota struct {
			used        string
			limit       uint64
			scope       string
			mode        iam.TrafficQuotaMode
			periodStart *time.Time
			periodEnd   *time.Time
		}
		type tenantQuota struct {
			tenant iam.Tenant
			policy iam.Policy
		}

		// UserPolicies are node-local lifetime policies. Keep enforcing them
		// as before, including any Owner-defined plan that predates the tenant
		// management surface.
		exceededUsers := make(map[string]exceededQuota)
		for _, policy := range plan.UserPolicies {
			if policy.TrafficQuota == nil {
				continue
			}
			exceeded, used, err := clusterQuotaUsage(ctx, s.pool, `
SELECT CAST(COALESCE(SUM(bytes),0) AS TEXT)
FROM usage_rollups
WHERE user_id=$1
`, policy.TrafficQuota.Bytes, policy.UserID)
			if err != nil {
				return paused, err
			}
			if exceeded {
				exceededUsers[policy.UserID] = exceededQuota{
					used: used, limit: policy.TrafficQuota.Bytes, scope: "user", mode: iam.TrafficQuotaLifetime,
				}
			}
		}

		// A quota window is an account policy, not an inferred property of the
		// Desired State. Read it once per tenant represented by this plan.
		tenants := make(map[string]tenantQuota)
		missingTenants := make(map[string]bool)
		for _, forward := range plan.Forwards {
			if forward.UserID == "owner" || missingTenants[forward.UserID] {
				continue
			}
			if _, exists := tenants[forward.UserID]; exists {
				continue
			}
			tenant, tenantErr := s.TenantByID(ctx, forward.UserID)
			if errors.Is(tenantErr, iam.ErrNotFound) {
				missingTenants[forward.UserID] = true
				continue
			}
			if tenantErr != nil {
				return paused, tenantErr
			}
			policy, policyErr := s.TenantPolicy(ctx, forward.UserID)
			if errors.Is(policyErr, iam.ErrNotFound) {
				missingTenants[forward.UserID] = true
				continue
			}
			if policyErr != nil {
				return paused, policyErr
			}
			tenants[forward.UserID] = tenantQuota{tenant: tenant, policy: policy}
		}

		monthlyStart, monthlyEnd := quotaPeriodBounds(iam.TrafficQuotaMonthly, now)
		exceededMonthly := make(map[string]exceededQuota)
		for tenantID, assigned := range tenants {
			if assigned.policy.EffectiveTrafficQuotaMode() != iam.TrafficQuotaMonthly || assigned.policy.TrafficQuotaBytes == 0 {
				continue
			}
			exceeded, used, err := clusterQuotaUsage(ctx, s.pool, `
SELECT CAST(COALESCE(SUM(d.bytes),0) AS TEXT)
FROM usage_deltas d
JOIN usage_batches b ON b.node_id=d.node_id AND b.counter_epoch=d.counter_epoch AND b.sequence=d.sequence
WHERE d.user_id=$1 AND b.observed_at >= $2 AND b.observed_at < $3
`, assigned.policy.TrafficQuotaBytes, tenantID, *monthlyStart, *monthlyEnd)
			if err != nil {
				return paused, err
			}
			if exceeded {
				exceededMonthly[tenantID] = exceededQuota{
					used: used, limit: assigned.policy.TrafficQuotaBytes, scope: "user", mode: iam.TrafficQuotaMonthly,
					periodStart: monthlyStart, periodEnd: monthlyEnd,
				}
			}
		}

		reasons := make(map[string]exceededQuota)
		resumed := make(map[string]exceededQuota)
		changed := false
		for index := range plan.Forwards {
			forward := &plan.Forwards[index]
			if forward.Lifecycle == spec.LifecycleForceDeleting {
				continue
			}
			assigned, hasTenant := tenants[forward.UserID]

			// Only a pause explicitly marked by this function can auto-resume.
			// Before doing so, re-check every local condition that can make a
			// forward unsafe to revive without operator review.
			if forward.Lifecycle == spec.LifecyclePaused && forward.QuotaPausePeriodStart != nil {
				canResume := hasTenant && assigned.policy.EffectiveTrafficQuotaMode() == iam.TrafficQuotaMonthly && assigned.policy.TrafficQuotaBytes > 0 &&
					assigned.tenant.Status == iam.StatusActive && (assigned.tenant.ExpiresAt == nil || now.UTC().Before(assigned.tenant.ExpiresAt.UTC())) &&
					(forward.ExpiresAt == nil || now.UTC().Before(forward.ExpiresAt.UTC()))
				if !canResume {
					forward.QuotaPausePeriodStart = nil
					changed = true
				} else if forward.QuotaPausePeriodStart.Before(*monthlyStart) {
					forward.Lifecycle = spec.LifecycleActive
					forward.DrainDeadline = nil
					forward.QuotaPausePeriodStart = nil
					forward.ResourceVersion++
					resumed[forward.ID] = exceededQuota{
						scope: "user", mode: iam.TrafficQuotaMonthly, periodStart: monthlyStart, periodEnd: monthlyEnd,
					}
					changed = true
				}
			}
			if forward.Lifecycle == spec.LifecyclePaused {
				continue
			}
			reason, exceeded := exceededUsers[forward.UserID]
			if !exceeded {
				reason, exceeded = exceededMonthly[forward.UserID]
			}
			if !exceeded && forward.TrafficQuota != nil {
				var used string
				exceeded, used, err = clusterQuotaUsage(ctx, s.pool, `
SELECT CAST(COALESCE(SUM(bytes),0) AS TEXT)
FROM usage_rollups
WHERE forward_id=$1
`, forward.TrafficQuota.Bytes, forward.ID)
				if err != nil {
					return paused, err
				}
				if exceeded {
					reason = exceededQuota{used: used, limit: forward.TrafficQuota.Bytes, scope: "forward", mode: iam.TrafficQuotaLifetime}
				}
			}
			if !exceeded {
				continue
			}
			forward.Lifecycle = spec.LifecyclePaused
			forward.DrainDeadline = nil
			if reason.mode == iam.TrafficQuotaMonthly {
				periodStart := *reason.periodStart
				forward.QuotaPausePeriodStart = &periodStart
			} else {
				forward.QuotaPausePeriodStart = nil
			}
			forward.ResourceVersion++
			reasons[forward.ID] = reason
			changed = true
		}
		if !changed {
			continue
		}

		plan.Revision = record.MaximumRevision + 1
		if _, err := s.ApplyClusterPlan(ctx, plan, actor); err != nil {
			if errors.Is(err, ErrRolloutInProgress) || errors.Is(err, ErrPlanRevisionConflict) {
				continue
			}
			return paused, fmt.Errorf("apply traffic quota enforcement to plan %s: %w", planID, err)
		}
		for forwardID, reason := range reasons {
			detail := map[string]any{
				"scope": reason.scope, "mode": reason.mode, "used_bytes": reason.used,
				"quota_bytes": reason.limit, "plan_id": plan.ID, "plan_revision": plan.Revision,
				"evaluated_at": now.UTC(),
			}
			if reason.periodStart != nil {
				detail["period_start"] = reason.periodStart.UTC()
				detail["period_end"] = reason.periodEnd.UTC()
			}
			if err := s.RecordManagementAudit(ctx, iam.AuditEvent{
				ActorUsername: actor, ActorRole: iam.Role("system"),
				Action: "traffic.quota.enforce", ResourceType: "forward", ResourceID: forwardID, Outcome: "success", Detail: detail,
			}); err != nil {
				return paused, err
			}
			paused++
		}
		for forwardID, reason := range resumed {
			if _, rePaused := reasons[forwardID]; rePaused {
				continue
			}
			if err := s.RecordManagementAudit(ctx, iam.AuditEvent{
				ActorUsername: actor, ActorRole: iam.Role("system"),
				Action: "traffic.quota.monthly.reset", ResourceType: "forward", ResourceID: forwardID, Outcome: "success",
				Detail: map[string]any{
					"scope": reason.scope, "mode": reason.mode, "period_start": reason.periodStart.UTC(), "period_end": reason.periodEnd.UTC(),
					"plan_id": plan.ID, "plan_revision": plan.Revision, "evaluated_at": now.UTC(),
				},
			}); err != nil {
				return paused, err
			}
		}
	}
	return paused, nil
}

func clusterQuotaUsage(ctx context.Context, source queryer, query string, quota uint64, arguments ...any) (bool, string, error) {
	var total string
	if err := source.QueryRow(ctx, query, arguments...).Scan(&total); errors.Is(err, sql.ErrNoRows) {
		return false, "0", nil
	} else if err != nil {
		return false, "", fmt.Errorf("read cluster traffic quota total: %w", err)
	}
	value, ok := new(big.Int).SetString(total, 10)
	if !ok {
		return false, "", errors.New("cluster traffic quota total is invalid")
	}
	limit := new(big.Int).SetUint64(quota)
	return value.Cmp(limit) >= 0, total, nil
}
