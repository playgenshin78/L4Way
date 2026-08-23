package store

import (
	"context"
	"fmt"
	"time"

	"l4way.local/l4way/internal/controller/iam"
)

// UsageTotals keeps both observed L3 directions. Upload is client to target;
// download is target to client. TotalBytes is their sum and is the only value
// used for quota accounting.
type UsageTotals struct {
	UploadBytes   uint64
	DownloadBytes uint64
	TotalBytes    uint64
}

type UsageSeriesPoint struct {
	Day string `json:"day"`
	UsageTotals
}

type UsageForwardTotal struct {
	ForwardID string `json:"forward_id"`
	UserID    string `json:"user_id"`
	Protocol  string `json:"protocol"`
	UsageTotals
}

type UsageNodeTotal struct {
	NodeID string `json:"node_id"`
	UsageTotals
}

type UsageSummary struct {
	Series    []UsageSeriesPoint
	ByForward []UsageForwardTotal
	ByNode    []UsageNodeTotal
	UsageTotals
}

// UsageQuota is the amount which applies to an account-wide quota window. A
// nil period means lifetime (or unlimited historical) usage; monthly quotas
// use UTC calendar-month boundaries.
type UsageQuota struct {
	UsageTotals
	PeriodStart *time.Time
	PeriodEnd   *time.Time
}

func (s *Store) ReadUsageSummary(ctx context.Context, tenantID string, since, until time.Time) (UsageSummary, error) {
	if !since.Before(until) {
		return UsageSummary{}, fmt.Errorf("usage time range must be positive")
	}
	filter := ""
	arguments := []any{since.UTC(), until.UTC()}
	if tenantID != "" {
		filter = " AND d.user_id=$3"
		arguments = append(arguments, tenantID)
	}
	rows, err := s.pool.Query(ctx, `
SELECT strftime('%Y-%m-%d',b.observed_at),
       COALESCE(SUM(CASE WHEN d.direction='upload' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(CASE WHEN d.direction='download' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(d.bytes),0)
FROM usage_deltas d
JOIN usage_batches b ON b.node_id=d.node_id AND b.counter_epoch=d.counter_epoch AND b.sequence=d.sequence
WHERE b.observed_at >= $1 AND b.observed_at < $2`+filter+`
GROUP BY strftime('%Y-%m-%d',b.observed_at)
ORDER BY strftime('%Y-%m-%d',b.observed_at)`, arguments...)
	if err != nil {
		return UsageSummary{}, fmt.Errorf("read usage series: %w", err)
	}
	result := UsageSummary{Series: []UsageSeriesPoint{}, ByForward: []UsageForwardTotal{}, ByNode: []UsageNodeTotal{}}
	for rows.Next() {
		var point UsageSeriesPoint
		var upload, download, total int64
		if err := rows.Scan(&point.Day, &upload, &download, &total); err != nil {
			rows.Close()
			return UsageSummary{}, fmt.Errorf("scan usage series: %w", err)
		}
		point.UsageTotals = usageTotals(upload, download, total)
		result.Series = append(result.Series, point)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return UsageSummary{}, fmt.Errorf("iterate usage series: %w", err)
	}
	rows.Close()

	rows, err = s.pool.Query(ctx, `
SELECT d.forward_id,d.user_id,d.protocol,
       COALESCE(SUM(CASE WHEN d.direction='upload' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(CASE WHEN d.direction='download' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(d.bytes),0)
FROM usage_deltas d
JOIN usage_batches b ON b.node_id=d.node_id AND b.counter_epoch=d.counter_epoch AND b.sequence=d.sequence
WHERE b.observed_at >= $1 AND b.observed_at < $2`+filter+`
GROUP BY d.forward_id,d.user_id,d.protocol
ORDER BY COALESCE(SUM(d.bytes),0) DESC,d.forward_id,d.user_id,d.protocol`, arguments...)
	if err != nil {
		return UsageSummary{}, fmt.Errorf("read usage by forward: %w", err)
	}
	for rows.Next() {
		var item UsageForwardTotal
		var upload, download, total int64
		if err := rows.Scan(&item.ForwardID, &item.UserID, &item.Protocol, &upload, &download, &total); err != nil {
			rows.Close()
			return UsageSummary{}, fmt.Errorf("scan usage by forward: %w", err)
		}
		item.UsageTotals = usageTotals(upload, download, total)
		result.ByForward = append(result.ByForward, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return UsageSummary{}, fmt.Errorf("iterate usage by forward: %w", err)
	}
	rows.Close()

	rows, err = s.pool.Query(ctx, `
SELECT d.node_id,
       COALESCE(SUM(CASE WHEN d.direction='upload' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(CASE WHEN d.direction='download' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(d.bytes),0)
FROM usage_deltas d
JOIN usage_batches b ON b.node_id=d.node_id AND b.counter_epoch=d.counter_epoch AND b.sequence=d.sequence
WHERE b.observed_at >= $1 AND b.observed_at < $2`+filter+`
GROUP BY d.node_id
ORDER BY COALESCE(SUM(d.bytes),0) DESC,d.node_id`, arguments...)
	if err != nil {
		return UsageSummary{}, fmt.Errorf("read usage by node: %w", err)
	}
	for rows.Next() {
		var item UsageNodeTotal
		var upload, download, total int64
		if err := rows.Scan(&item.NodeID, &upload, &download, &total); err != nil {
			rows.Close()
			return UsageSummary{}, fmt.Errorf("scan usage by node: %w", err)
		}
		item.UsageTotals = usageTotals(upload, download, total)
		result.ByNode = append(result.ByNode, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return UsageSummary{}, fmt.Errorf("iterate usage by node: %w", err)
	}
	rows.Close()

	totals, err := s.readLifetimeUsageTotals(ctx, tenantID)
	if err != nil {
		return UsageSummary{}, err
	}
	result.UsageTotals = totals
	return result, nil
}

// ReadTenantQuotaUsage returns the usage window used by a tenant's current
// account-wide quota. Monthly measurements are calculated from immutable usage
// batches, while lifetime measurements use the durable rollup.
func (s *Store) ReadTenantQuotaUsage(ctx context.Context, tenantID string, mode iam.TrafficQuotaMode, now time.Time) (UsageQuota, error) {
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return UsageQuota{}, err
	}
	if mode != iam.TrafficQuotaMonthly {
		totals, err := s.readLifetimeUsageTotals(ctx, tenantID)
		return UsageQuota{UsageTotals: totals}, err
	}
	start, end := quotaPeriodBounds(mode, now)
	var upload, download, total int64
	err := s.pool.QueryRow(ctx, `
SELECT COALESCE(SUM(CASE WHEN d.direction='upload' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(CASE WHEN d.direction='download' THEN d.bytes ELSE 0 END),0),
       COALESCE(SUM(d.bytes),0)
FROM usage_deltas d
JOIN usage_batches b ON b.node_id=d.node_id AND b.counter_epoch=d.counter_epoch AND b.sequence=d.sequence
WHERE d.user_id=$1 AND b.observed_at >= $2 AND b.observed_at < $3`, tenantID, *start, *end).Scan(&upload, &download, &total)
	if err != nil {
		return UsageQuota{}, fmt.Errorf("read monthly tenant usage: %w", err)
	}
	return UsageQuota{UsageTotals: usageTotals(upload, download, total), PeriodStart: start, PeriodEnd: end}, nil
}

func (s *Store) readLifetimeUsageTotals(ctx context.Context, tenantID string) (UsageTotals, error) {
	query := `
SELECT COALESCE(SUM(CASE WHEN direction='upload' THEN bytes ELSE 0 END),0),
       COALESCE(SUM(CASE WHEN direction='download' THEN bytes ELSE 0 END),0),
       COALESCE(SUM(bytes),0)
FROM usage_rollups`
	arguments := []any{}
	if tenantID != "" {
		query += ` WHERE user_id=$1`
		arguments = append(arguments, tenantID)
	}
	var upload, download, total int64
	if err := s.pool.QueryRow(ctx, query, arguments...).Scan(&upload, &download, &total); err != nil {
		return UsageTotals{}, fmt.Errorf("read lifetime usage: %w", err)
	}
	return usageTotals(upload, download, total), nil
}

func quotaPeriodBounds(mode iam.TrafficQuotaMode, now time.Time) (*time.Time, *time.Time) {
	if mode != iam.TrafficQuotaMonthly {
		return nil, nil
	}
	now = now.UTC()
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, 0)
	return &start, &end
}

func usageTotals(upload, download, total int64) UsageTotals {
	result := UsageTotals{}
	if upload > 0 {
		result.UploadBytes = uint64(upload)
	}
	if download > 0 {
		result.DownloadBytes = uint64(download)
	}
	if total > 0 {
		result.TotalBytes = uint64(total)
	}
	return result
}
