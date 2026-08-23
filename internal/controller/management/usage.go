package management

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"l4way.local/l4way/internal/controller/iam"
)

type usageSeriesPoint struct {
	Timestamp     time.Time `json:"ts"`
	UploadBytes   uint64    `json:"upload_bytes"`
	DownloadBytes uint64    `json:"download_bytes"`
	Bytes         uint64    `json:"bytes"`
}

type usageForwardView struct {
	ForwardID     string `json:"forward_id"`
	Name          string `json:"name"`
	Protocol      string `json:"protocol"`
	UploadBytes   uint64 `json:"upload_bytes"`
	DownloadBytes uint64 `json:"download_bytes"`
	Bytes         uint64 `json:"bytes"`
}

type usageLineView struct {
	LineID        string `json:"line_id"`
	Name          string `json:"name"`
	UploadBytes   uint64 `json:"upload_bytes"`
	DownloadBytes uint64 `json:"download_bytes"`
	Bytes         uint64 `json:"bytes"`
}

type usageNodeView struct {
	NodeID        string `json:"node_id"`
	Name          string `json:"name"`
	UploadBytes   uint64 `json:"upload_bytes"`
	DownloadBytes uint64 `json:"download_bytes"`
	Bytes         uint64 `json:"bytes"`
}

type usageTenantView struct {
	TenantID      string `json:"tenant_id"`
	Name          string `json:"name"`
	UploadBytes   uint64 `json:"upload_bytes"`
	DownloadBytes uint64 `json:"download_bytes"`
	Bytes         uint64 `json:"bytes"`
}

func (s *Server) handleUsage(writer http.ResponseWriter, request *http.Request) {
	days := 30
	if raw := request.URL.Query().Get("days"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed != 7 && parsed != 30 && parsed != 90 {
			writeError(writer, http.StatusBadRequest, "invalid_request", "days must be 7, 30 or 90")
			return
		}
		days = parsed
	}
	now := s.config.Now().UTC()
	end := now.Truncate(24 * time.Hour).Add(24 * time.Hour)
	start := end.AddDate(0, 0, -days)
	session := sessionFromContext(request.Context())
	tenantID := ""
	if session.Account.Role == iam.RoleTenant {
		tenantID = session.Account.TenantID
	}
	summary, err := s.repository.ReadUsageSummary(request.Context(), tenantID, start, end)
	if err != nil {
		s.internalError(writer, "read usage summary", err)
		return
	}
	byDay := make(map[string]usageSeriesPoint, len(summary.Series))
	for _, point := range summary.Series {
		byDay[point.Day] = usageSeriesPoint{
			UploadBytes: point.UploadBytes, DownloadBytes: point.DownloadBytes, Bytes: point.TotalBytes,
		}
	}
	series := make([]usageSeriesPoint, 0, days)
	for day := start; day.Before(end); day = day.AddDate(0, 0, 1) {
		point := byDay[day.Format("2006-01-02")]
		point.Timestamp = day
		series = append(series, point)
	}
	names := make(map[string]string)
	forwardLines := make(map[string]string)
	if record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID); err == nil {
		for _, forward := range record.Plan.Forwards {
			names[forward.ID] = fmt.Sprintf("%s:%d", forward.Listen.Address, forward.Listen.Port)
			forwardLines[forward.ID] = forward.TunnelID
		}
	}
	lineNames := make(map[string]string)
	if templates, err := s.repository.ListTunnelTemplates(request.Context(), tenantID); err == nil {
		for _, template := range templates {
			lineNames[template.ID] = template.Name
		}
	}
	forwardTotals := make(map[string]*usageForwardView)
	forwardProtocols := make(map[string]map[string]bool)
	lineTotals := make(map[string]*usageLineView)
	tenantTotals := make(map[string]*usageTenantView)
	for _, item := range summary.ByForward {
		forward, exists := forwardTotals[item.ForwardID]
		if !exists {
			name := names[item.ForwardID]
			if name == "" {
				name = item.ForwardID
			}
			forward = &usageForwardView{ForwardID: item.ForwardID, Name: name}
			forwardTotals[item.ForwardID] = forward
		}
		forward.UploadBytes += item.UploadBytes
		forward.DownloadBytes += item.DownloadBytes
		forward.Bytes += item.TotalBytes
		if forwardProtocols[item.ForwardID] == nil {
			forwardProtocols[item.ForwardID] = make(map[string]bool)
		}
		forwardProtocols[item.ForwardID][strings.ToLower(item.Protocol)] = true

		lineID := forwardLines[item.ForwardID]
		if lineID == "" {
			lineID = "removed"
		}
		line, exists := lineTotals[lineID]
		if !exists {
			lineName := lineNames[lineID]
			if lineName == "" {
				lineName = "已归档线路"
			}
			line = &usageLineView{LineID: lineID, Name: lineName}
			lineTotals[lineID] = line
		}
		line.UploadBytes += item.UploadBytes
		line.DownloadBytes += item.DownloadBytes
		line.Bytes += item.TotalBytes

		if session.Account.Role == iam.RoleOwner {
			tenant, exists := tenantTotals[item.UserID]
			if !exists {
				name := item.UserID
				if item.UserID == "owner" {
					name = "管理员自用"
				} else if record, err := s.repository.TenantByID(request.Context(), item.UserID); err == nil {
					name = record.Name
				}
				tenant = &usageTenantView{TenantID: item.UserID, Name: name}
				tenantTotals[item.UserID] = tenant
			}
			tenant.UploadBytes += item.UploadBytes
			tenant.DownloadBytes += item.DownloadBytes
			tenant.Bytes += item.TotalBytes
		}
	}
	byForward := make([]usageForwardView, 0, len(forwardTotals))
	for forwardID, item := range forwardTotals {
		protocols := make([]string, 0, 2)
		for _, protocol := range []string{"tcp", "udp"} {
			if forwardProtocols[forwardID][protocol] {
				protocols = append(protocols, strings.ToUpper(protocol))
			}
		}
		item.Protocol = strings.Join(protocols, " / ")
		byForward = append(byForward, *item)
	}
	sort.Slice(byForward, func(i, j int) bool {
		if byForward[i].Bytes != byForward[j].Bytes {
			return byForward[i].Bytes > byForward[j].Bytes
		}
		return byForward[i].Name < byForward[j].Name
	})
	byLine := make([]usageLineView, 0, len(lineTotals))
	for _, item := range lineTotals {
		byLine = append(byLine, *item)
	}
	sort.Slice(byLine, func(i, j int) bool {
		if byLine[i].Bytes != byLine[j].Bytes {
			return byLine[i].Bytes > byLine[j].Bytes
		}
		return byLine[i].Name < byLine[j].Name
	})
	byNode := make([]usageNodeView, 0)
	if session.Account.Role == iam.RoleOwner {
		nodeNames := make(map[string]string)
		if nodes, err := s.repository.ListNodes(request.Context(), 500, 0); err == nil {
			for _, node := range nodes {
				nodeNames[node.ID] = node.ID
			}
		}
		for _, item := range summary.ByNode {
			name := nodeNames[item.NodeID]
			if name == "" {
				name = item.NodeID
			}
			byNode = append(byNode, usageNodeView{
				NodeID: item.NodeID, Name: name, UploadBytes: item.UploadBytes, DownloadBytes: item.DownloadBytes, Bytes: item.TotalBytes,
			})
		}
		sort.Slice(byNode, func(i, j int) bool {
			if byNode[i].Bytes != byNode[j].Bytes {
				return byNode[i].Bytes > byNode[j].Bytes
			}
			return byNode[i].Name < byNode[j].Name
		})
	}
	byTenant := make([]usageTenantView, 0)
	if session.Account.Role == iam.RoleOwner {
		byTenant = make([]usageTenantView, 0, len(tenantTotals))
		for _, item := range tenantTotals {
			byTenant = append(byTenant, *item)
		}
		sort.Slice(byTenant, func(i, j int) bool {
			if byTenant[i].Bytes != byTenant[j].Bytes {
				return byTenant[i].Bytes > byTenant[j].Bytes
			}
			return byTenant[i].Name < byTenant[j].Name
		})
	}

	history := map[string]any{
		"used_bytes": summary.TotalBytes, "upload_bytes": summary.UploadBytes, "download_bytes": summary.DownloadBytes,
	}
	quota := map[string]any{
		"mode": string(iam.TrafficQuotaUnlimited), "used_bytes": summary.TotalBytes,
		"upload_bytes": summary.UploadBytes, "download_bytes": summary.DownloadBytes,
		"quota_bytes": nil, "period_start": nil, "period_end": nil,
	}
	var rateLimitMbps any
	var expiresAt any
	if tenantID != "" {
		policy, err := s.repository.TenantPolicy(request.Context(), tenantID)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		tenant, err := s.repository.TenantByID(request.Context(), tenantID)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		mode := policy.EffectiveTrafficQuotaMode()
		quotaUsage, err := s.repository.ReadTenantQuotaUsage(request.Context(), tenantID, mode, now)
		if err != nil {
			s.internalError(writer, "read tenant quota usage", err)
			return
		}
		quota = map[string]any{
			"mode": string(mode), "used_bytes": quotaUsage.TotalBytes,
			"upload_bytes": quotaUsage.UploadBytes, "download_bytes": quotaUsage.DownloadBytes,
			"quota_bytes": nil, "period_start": quotaUsage.PeriodStart, "period_end": quotaUsage.PeriodEnd,
		}
		if mode != iam.TrafficQuotaUnlimited {
			quota["quota_bytes"] = policy.TrafficQuotaBytes
		}
		rate := policy.IngressRateLimitBPS
		if policy.EgressRateLimitBPS > rate {
			rate = policy.EgressRateLimitBPS
		}
		if rate > 0 {
			rateLimitMbps = float64(rate) / 1_000_000
		}
		if tenant.ExpiresAt != nil {
			expiresAt = tenant.ExpiresAt
		}
	}
	writeData(writer, http.StatusOK, map[string]any{
		"scope":           map[bool]string{true: "account", false: "platform"}[tenantID != ""],
		"measurement":     "L3 bytes including IP headers and retransmissions; quota charges both directions together",
		"range_days":      days,
		"series":          series,
		"by_forward":      byForward,
		"by_line":         byLine,
		"by_node":         byNode,
		"by_tenant":       byTenant,
		"history":         history,
		"quota":           quota,
		"rate_limit_mbps": rateLimitMbps,
		"expires_at":      expiresAt,
	})
}
