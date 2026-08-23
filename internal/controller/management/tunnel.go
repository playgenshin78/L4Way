package management

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/spec"
)

// tunnelInput keeps the historic Go type and storage name, but its public API
// is deliberately a product-level line. Tenants never submit node IDs or a
// carrier choice.
type tunnelInput struct {
	Name             string   `json:"name"`
	Type             string   `json:"type"`
	IngressNodeID    string   `json:"ingress_node_id"`
	ExitNodeID       string   `json:"exit_node_id,omitempty"`
	ListenAddress    string   `json:"listen_address"`
	PortStart        uint16   `json:"port_start"`
	PortEnd          uint16   `json:"port_end"`
	TenantIDs        []string `json:"tenant_ids"`
	AllowNewForwards *bool    `json:"allow_new_forwards,omitempty"`
	// Enabled is accepted for API compatibility with beta clients. New clients
	// use allow_new_forwards, which describes the product behavior directly.
	Enabled         *bool  `json:"enabled,omitempty"`
	ResourceVersion uint64 `json:"resource_version,omitempty"`
}

type tunnelView struct {
	ID               string      `json:"id"`
	Name             string      `json:"name"`
	Type             string      `json:"type,omitempty"`
	IngressNodeID    string      `json:"ingress_node_id,omitempty"`
	ExitNodeID       string      `json:"exit_node_id,omitempty"`
	ListenAddress    *netip.Addr `json:"listen_address,omitempty"`
	PortStart        uint16      `json:"port_start,omitempty"`
	PortEnd          uint16      `json:"port_end,omitempty"`
	AllowNewForwards bool        `json:"allow_new_forwards"`
	// Retained for beta API compatibility. It is not a product term rendered by
	// the web UI.
	Enabled         bool      `json:"enabled"`
	TenantIDs       []string  `json:"tenant_ids,omitempty"`
	ResourceVersion uint64    `json:"resource_version"`
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
}

func tunnelViewFor(template store.TunnelTemplate, owner bool) tunnelView {
	view := tunnelView{
		ID: template.ID, Name: template.Name, AllowNewForwards: template.Enabled, Enabled: template.Enabled,
		ResourceVersion: template.ResourceVersion, CreatedAt: template.CreatedAt, UpdatedAt: template.UpdatedAt,
	}
	if owner {
		view.Type = lineTypeFor(template.PathMode)
		view.IngressNodeID = template.IngressNodeID
		view.ExitNodeID = template.ExitNodeID
		listenAddress := template.ListenAddress
		view.ListenAddress = &listenAddress
		view.PortStart = template.PortStart
		view.PortEnd = template.PortEnd
		view.TenantIDs = append([]string(nil), template.TenantIDs...)
	}
	return view
}

func lineTypeFor(pathMode spec.PathMode) string {
	if pathMode == spec.PathDirect {
		return "direct"
	}
	return "relay"
}

func (s *Server) handleListTunnels(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	tenantID := ""
	if session.Account.Role == iam.RoleTenant {
		tenantID = session.Account.TenantID
	}
	templates, err := s.repository.ListTunnelTemplates(request.Context(), tenantID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	items := make([]tunnelView, 0, len(templates))
	for _, template := range templates {
		items = append(items, tunnelViewFor(template, session.Account.Role == iam.RoleOwner))
	}
	writeData(writer, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleGetTunnel(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	template, err := s.repository.TunnelTemplateByID(request.Context(), lineIDFromRequest(request))
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if session.Account.Role == iam.RoleTenant && (!template.Enabled || !template.AllowsTenant(session.Account.TenantID)) {
		s.writeRepositoryError(writer, iam.ErrNotFound)
		return
	}
	writeData(writer, http.StatusOK, tunnelViewFor(template, session.Account.Role == iam.RoleOwner))
}

func (s *Server) handleCreateTunnel(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input tunnelInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.ResourceVersion != 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "创建线路时不应填写版本号")
		return
	}
	id, err := iam.NewID("line")
	if err != nil {
		s.internalError(writer, "generate line identity", err)
		return
	}
	template, err := tunnelTemplateFromInput(id, input, 0)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if err := s.validateTunnelTemplatePlan(request.Context(), record.Plan, template); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	template, err = s.repository.CreateTunnelTemplate(request.Context(), template)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "line.create", "line", template.ID, "success", map[string]any{"type": lineTypeFor(template.PathMode)})
	writeData(writer, http.StatusCreated, tunnelViewFor(template, true))
}

func (s *Server) handleUpdateTunnel(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input tunnelInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.ResourceVersion == 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "保存线路需要版本号，请刷新页面后重试")
		return
	}
	lineID := lineIDFromRequest(request)
	if err := spec.ValidateIdentifier("line_id", lineID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", "线路编号无效")
		return
	}
	existing, err := s.repository.TunnelTemplateByID(request.Context(), lineID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	template, err := tunnelTemplateFromInput(lineID, input, input.ResourceVersion)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if existing.PathMode != template.PathMode {
		writeError(writer, http.StatusBadRequest, "invalid_request", "线路类型创建后不能修改；如需更换类型，请新建一条线路")
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if tunnelUsedByForward(record.Plan, lineID) && lineImmutableFieldsChanged(existing, template) {
		writeError(writer, http.StatusConflict, "line_in_use", "这条线路已有转发在使用；不能修改类型、节点、入口 IP 或端口范围")
		return
	}
	if err := s.validateTunnelTemplatePlan(request.Context(), record.Plan, template); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	session := sessionFromContext(request.Context())
	paused, err := s.pauseRemovedTenantLineForwards(request, session, record, lineID, removedTenantIDs(existing.TenantIDs, template.TenantIDs))
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	template, err = s.repository.UpdateTunnelTemplate(request.Context(), template)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	s.auditSession(request.Context(), request, session, "line.update", "line", template.ID, "success", map[string]any{"resource_version": template.ResourceVersion, "paused_forwards": paused})
	writeData(writer, http.StatusOK, tunnelViewFor(template, true))
}

func (s *Server) handleDeleteTunnel(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()
	lineID := lineIDFromRequest(request)
	if err := spec.ValidateIdentifier("line_id", lineID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", "线路编号无效")
		return
	}
	expected, err := parseResourceVersion(request)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if tunnelUsedByForward(record.Plan, lineID) {
		writeError(writer, http.StatusConflict, "line_in_use", "这条线路仍有转发在使用；请先删除相关转发")
		return
	}
	if err := s.repository.DeleteTunnelTemplate(request.Context(), lineID, expected); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "line.delete", "line", lineID, "success", nil)
	writer.WriteHeader(http.StatusNoContent)
}

func tunnelTemplateFromInput(id string, input tunnelInput, resourceVersion uint64) (store.TunnelTemplate, error) {
	address, err := netip.ParseAddr(strings.TrimSpace(input.ListenAddress))
	if err != nil {
		return store.TunnelTemplate{}, errors.New("请选择有效的入口 IPv4 地址")
	}
	pathMode, err := linePathMode(input.Type, input.ExitNodeID)
	if err != nil {
		return store.TunnelTemplate{}, err
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	if input.AllowNewForwards != nil {
		enabled = *input.AllowNewForwards
	}
	return (store.TunnelTemplate{
		ID: id, Name: input.Name, PathMode: pathMode, IngressNodeID: strings.TrimSpace(input.IngressNodeID), ExitNodeID: strings.TrimSpace(input.ExitNodeID),
		ListenAddress: address, PortStart: input.PortStart, PortEnd: input.PortEnd, TenantIDs: input.TenantIDs,
		Enabled: enabled, ResourceVersion: resourceVersion,
	}).Canonical()
}

func linePathMode(value, exitNodeID string) (spec.PathMode, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "direct":
		return spec.PathDirect, nil
	case "relay", "via_exit":
		return spec.PathViaExit, nil
	case "":
		if strings.TrimSpace(exitNodeID) == "" {
			return spec.PathDirect, nil
		}
		return spec.PathViaExit, nil
	default:
		return "", errors.New("线路类型只能是直连线路或中转线路")
	}
}

func (s *Server) validateTunnelTemplatePlan(ctx context.Context, plan cluster.Plan, template store.TunnelTemplate) error {
	for _, tenantID := range template.TenantIDs {
		if _, err := s.repository.TenantByID(ctx, tenantID); err != nil {
			return err
		}
	}
	var ingress, exit *cluster.Node
	for index := range plan.Nodes {
		node := &plan.Nodes[index]
		switch node.ID {
		case template.IngressNodeID:
			ingress = node
		case template.ExitNodeID:
			exit = node
		}
	}
	if ingress == nil || !ingress.Enabled || !hasNodeRole(*ingress, cluster.RoleIngress) {
		return fmt.Errorf("入口节点 %s 不可用于线路", template.IngressNodeID)
	}
	ownsListenAddress := false
	for _, address := range ingress.ListenIPs {
		if address.Unmap() == template.ListenAddress.Unmap() {
			ownsListenAddress = true
			break
		}
	}
	if !ownsListenAddress {
		return fmt.Errorf("入口 IP %s 不属于所选入口节点", template.ListenAddress)
	}
	if template.PathMode == spec.PathDirect {
		return nil
	}
	if exit == nil || !exit.Enabled || !hasNodeRole(*exit, cluster.RoleExit) {
		return fmt.Errorf("出口节点 %s 不可用于中转线路", template.ExitNodeID)
	}
	for _, first := range ingress.FabricLinks {
		if first.PeerNodeID != exit.ID {
			continue
		}
		for _, second := range exit.FabricLinks {
			if second.PeerNodeID == ingress.ID && second.Transport == first.Transport {
				return nil
			}
		}
	}
	return fmt.Errorf("入口节点 %s 与出口节点 %s 之间没有可用连接，请先完成节点连接配置", ingress.ID, exit.ID)
}

func hasNodeRole(node cluster.Node, role cluster.NodeRole) bool {
	for _, candidate := range node.Roles {
		if candidate == role {
			return true
		}
	}
	return false
}

func lineImmutableFieldsChanged(first, second store.TunnelTemplate) bool {
	return first.PathMode != second.PathMode || first.IngressNodeID != second.IngressNodeID || first.ExitNodeID != second.ExitNodeID ||
		first.ListenAddress.Unmap() != second.ListenAddress.Unmap() || first.PortStart != second.PortStart || first.PortEnd != second.PortEnd
}

func removedTenantIDs(previous, next []string) []string {
	keep := make(map[string]struct{}, len(next))
	for _, tenantID := range next {
		keep[tenantID] = struct{}{}
	}
	result := make([]string, 0)
	for _, tenantID := range previous {
		if _, exists := keep[tenantID]; !exists {
			result = append(result, tenantID)
		}
	}
	return result
}

func (s *Server) pauseRemovedTenantLineForwards(request *http.Request, session iam.Session, record store.ActiveClusterPlan, lineID string, tenantIDs []string) (int, error) {
	if len(tenantIDs) == 0 {
		return 0, nil
	}
	removed := make(map[string]struct{}, len(tenantIDs))
	for _, tenantID := range tenantIDs {
		removed[tenantID] = struct{}{}
	}
	plan := record.Plan.Canonical()
	paused := 0
	for index := range plan.Forwards {
		forward := &plan.Forwards[index]
		if forward.TunnelID != lineID || forward.Lifecycle == spec.LifecycleForceDeleting {
			continue
		}
		if _, exists := removed[forward.UserID]; !exists || forward.Lifecycle == spec.LifecyclePaused {
			continue
		}
		forward.Lifecycle = spec.LifecyclePaused
		forward.DrainDeadline = nil
		forward.QuotaPausePeriodStart = nil
		forward.ResourceVersion++
		paused++
	}
	if paused == 0 {
		return 0, nil
	}
	plan.Revision = record.MaximumRevision + 1
	if _, err := s.applyManagementPlan(request, session, plan); err != nil {
		return 0, err
	}
	return paused, nil
}

func tunnelUsedByForward(plan cluster.Plan, tunnelID string) bool {
	for _, forward := range plan.Forwards {
		if forward.TunnelID == tunnelID {
			return true
		}
	}
	return false
}

func (s *Server) nodeUsedByTunnel(ctx context.Context, nodeID string) (bool, error) {
	templates, err := s.repository.ListTunnelTemplates(ctx, "")
	if err != nil {
		return false, err
	}
	for _, template := range templates {
		if template.IngressNodeID == nodeID || template.ExitNodeID == nodeID {
			return true, nil
		}
	}
	return false, nil
}

func lineIDFromRequest(request *http.Request) string {
	if lineID := strings.TrimSpace(request.PathValue("lineID")); lineID != "" {
		return lineID
	}
	return strings.TrimSpace(request.PathValue("tunnelID"))
}

func parseResourceVersion(request *http.Request) (uint64, error) {
	value := strings.TrimSpace(request.URL.Query().Get("resource_version"))
	if value == "" {
		return 0, errors.New("缺少版本号，请刷新页面后重试")
	}
	resourceVersion, err := strconv.ParseUint(value, 10, 64)
	if err != nil || resourceVersion == 0 {
		return 0, errors.New("版本号无效，请刷新页面后重试")
	}
	return resourceVersion, nil
}
