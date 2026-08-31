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
	BindAddress      string   `json:"bind_address,omitempty"`
	AccessHost       *string  `json:"access_host,omitempty"`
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
	BindAddress      *netip.Addr `json:"bind_address,omitempty"`
	AccessHost       string      `json:"access_host"`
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
	ForwardsCount   uint32    `json:"forwards_count"`
	DesiredForwards uint32    `json:"desired_forwards"`
	AppliedForwards *uint32   `json:"applied_forwards,omitempty"`
	PortsUsed       uint32    `json:"ports_used,omitempty"`
	PortsAvailable  uint32    `json:"ports_available"`
	ResourceState
}

func tunnelViewFor(template store.TunnelTemplate, owner bool) tunnelView {
	view := tunnelView{
		ID: template.ID, Name: template.Name, AccessHost: template.AccessHost, AllowNewForwards: template.Enabled, Enabled: template.Enabled,
		ResourceVersion: template.ResourceVersion, CreatedAt: template.CreatedAt, UpdatedAt: template.UpdatedAt,
		ResourceState: newResourceState("existing_forwards_only"),
	}
	view.Reachability = stateNotApplicable
	view.allow("edit", "delete")
	if template.Enabled {
		view.DesiredStatus = "accepting_new_forwards"
	}
	if owner {
		view.Type = lineTypeFor(template.PathMode)
		view.IngressNodeID = template.IngressNodeID
		view.ExitNodeID = template.ExitNodeID
		listenAddress := template.ListenAddress
		view.ListenAddress = &listenAddress
		view.BindAddress = &listenAddress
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
	search := strings.ToLower(strings.TrimSpace(request.URL.Query().Get("search")))
	if search != "" {
		filtered := templates[:0]
		for _, template := range templates {
			if strings.Contains(strings.ToLower(template.ID), search) || strings.Contains(strings.ToLower(template.Name), search) || strings.Contains(strings.ToLower(template.AccessHost), search) {
				filtered = append(filtered, template)
			}
		}
		templates = filtered
	}
	total := len(templates)
	limit, offset := pagination(request)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	templates = templates[offset:end]
	items := make([]tunnelView, 0, len(templates))
	for _, template := range templates {
		items = append(items, tunnelViewFor(template, session.Account.Role == iam.RoleOwner))
	}
	if err := s.decorateTunnelViews(request.Context(), session, templates, items); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	writeData(writer, http.StatusOK, map[string]any{"items": items, "total": total, "limit": limit, "offset": offset})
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
	view := tunnelViewFor(template, session.Account.Role == iam.RoleOwner)
	views := []tunnelView{view}
	if err := s.decorateTunnelViews(request.Context(), session, []store.TunnelTemplate{template}, views); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	writeData(writer, http.StatusOK, views[0])
}

func (s *Server) decorateTunnelViews(ctx context.Context, session iam.Session, templates []store.TunnelTemplate, views []tunnelView) error {
	if len(templates) != len(views) {
		return errors.New("line view decoration mismatch")
	}
	counts := make(map[string]uint32)
	usedPorts := make(map[string]map[uint16]struct{})
	planNodes := make(map[string]cluster.Node)
	record, err := s.repository.ActiveClusterPlan(ctx, s.config.PlanID)
	if err != nil && !errors.Is(err, store.ErrClusterPlanNotFound) {
		return err
	}
	planMutationBlocked := false
	if err == nil {
		status, statusErr := s.repository.ClusterStatus(ctx, s.config.PlanID)
		if statusErr != nil {
			return statusErr
		}
		planMutationBlocked = rolloutBlocksPlanMutation(status.LatestRollout)
		for _, node := range record.Plan.Nodes {
			planNodes[node.ID] = node
		}
		for _, forward := range record.Plan.Forwards {
			if session.Account.Role != iam.RoleTenant || forward.UserID == session.Account.TenantID {
				counts[forward.TunnelID]++
			}
			if usedPorts[forward.TunnelID] == nil {
				usedPorts[forward.TunnelID] = make(map[uint16]struct{})
			}
			usedPorts[forward.TunnelID][forward.Listen.Port] = struct{}{}
		}
	}
	// Port capacity is shared by the whole line. Calculate it from every active
	// Forward and every non-terminal cleanup reservation, even for a Tenant
	// response, without exposing the owners of those reservations.
	cleanupTasks, err := s.repository.ListForwardCleanupTasks(ctx, s.config.PlanID, "")
	if err != nil {
		return err
	}
	cleaning := make(map[string]bool)
	for _, task := range cleanupTasks {
		if task.Status == "completed" || task.Status == "abandoned" {
			continue
		}
		cleaning[task.LineID] = true
		if usedPorts[task.LineID] == nil {
			usedPorts[task.LineID] = make(map[uint16]struct{})
		}
		usedPorts[task.LineID][task.ListenPort] = struct{}{}
	}
	nodes, err := s.listAllNodes(ctx)
	if err != nil {
		return err
	}
	nodesByID := make(map[string]store.NodeSummary, len(nodes))
	for _, node := range nodes {
		nodesByID[node.ID] = node
	}
	now := s.config.Now().UTC()
	for index, template := range templates {
		view := &views[index]
		admissionReady := lineAdmissionReady(template, planNodes)
		if template.Enabled && !admissionReady {
			view.DesiredStatus = "admission_blocked"
			view.block("line_node_not_accepting_new_work")
		}
		requiredNodes := []string{template.IngressNodeID}
		if template.ExitNodeID != "" && template.ExitNodeID != template.IngressNodeID {
			requiredNodes = append(requiredNodes, template.ExitNodeID)
		}
		allOnline := true
		missingNode := false
		incompatibleAgent := false
		nodeSyncing := false
		for _, nodeID := range requiredNodes {
			node, exists := nodesByID[nodeID]
			if !exists {
				missingNode = true
				allOnline = false
				continue
			}
			if !s.nodeOnline(node, now) {
				allOnline = false
			}
			if !nodeSupportsCurrentAgent(node) {
				incompatibleAgent = true
			}
			nodeSyncing = nodeSyncing || node.DesiredGeneration != node.AppliedGeneration
		}
		if allOnline {
			view.NodeStatus = "online"
		} else {
			view.NodeStatus = "offline"
		}
		view.ForwardsCount = counts[template.ID]
		view.DesiredForwards = view.ForwardsCount
		if !missingNode && !nodeSyncing {
			applied := view.ForwardsCount
			view.AppliedForwards = &applied
		}
		view.PortsUsed = uint32(len(usedPorts[template.ID]))
		capacity := uint32(template.PortEnd) - uint32(template.PortStart) + 1
		if view.PortsUsed < capacity {
			view.PortsAvailable = capacity - view.PortsUsed
		}
		if cleaning[template.ID] {
			view.OperationStatus = operationCleaning
			view.SyncStatus = syncSyncing
		}
		if incompatibleAgent {
			view.OperationStatus = operationUpgradeRequired
			view.block("agent_upgrade_required")
		}
		if missingNode {
			view.SyncStatus = syncError
			view.OperationStatus = operationFailed
			view.block("required_node_unavailable")
		} else if nodeSyncing && view.SyncStatus != syncError {
			view.SyncStatus = syncSyncing
			if view.OperationStatus == operationReady {
				view.OperationStatus = operationSyncing
			}
		}
		if session.Account.Role == iam.RoleTenant {
			// Availability is useful to the Tenant; the number of ports occupied by
			// other accounts is not. Keep the global capacity calculation internal.
			view.PortsUsed = 0
			view.AllowedActions = []string{}
			if template.Enabled && admissionReady && allOnline && !missingNode && !incompatibleAgent && view.PortsAvailable != 0 {
				view.allow("create_forward")
			} else if !template.Enabled {
				view.block("line_not_accepting_new_forwards")
			} else if !admissionReady {
				// The specific node reason was added above. Do not pretend the
				// visible port capacity alone makes the line usable.
			} else if !allOnline {
				view.block("line_node_offline")
			} else if incompatibleAgent {
				// agent_upgrade_required was added above.
			} else {
				view.block("port_pool_exhausted")
			}
			if planMutationBlocked {
				view.disallow("create_forward")
				view.block("config_syncing")
			}
			continue
		}
		view.AllowedActions = []string{"edit"}
		if template.Enabled && admissionReady && allOnline && !missingNode && !incompatibleAgent && view.PortsAvailable != 0 {
			view.allow("create_forward")
		} else if !template.Enabled {
			view.block("line_not_accepting_new_forwards")
		} else if !admissionReady {
			// line_node_not_accepting_new_work was added above.
		} else if !allOnline {
			view.block("line_node_offline")
		} else if incompatibleAgent {
			// agent_upgrade_required was added above.
		} else {
			view.block("port_pool_exhausted")
		}
		if view.ForwardsCount == 0 && !cleaning[template.ID] {
			view.allow("delete")
		} else {
			if view.ForwardsCount != 0 {
				view.block("line_has_forwards")
			}
			if cleaning[template.ID] {
				view.block("line_cleanup_pending")
			}
		}
		if planMutationBlocked {
			view.disallow("create_forward")
			view.block("config_syncing")
		}
	}
	return nil
}

func lineAdmissionReady(template store.TunnelTemplate, nodes map[string]cluster.Node) bool {
	ingress, exists := nodes[template.IngressNodeID]
	if !exists || !ingress.Enabled || !hasNodeRole(ingress, cluster.RoleIngress) {
		return false
	}
	bindAllowed := false
	for _, address := range ingress.ListenIPs {
		bindAllowed = bindAllowed || address.Unmap() == template.ListenAddress.Unmap()
	}
	if !bindAllowed {
		return false
	}
	if template.PathMode == spec.PathDirect {
		return true
	}
	exit, exists := nodes[template.ExitNodeID]
	return exists && exit.Enabled && hasNodeRole(exit, cluster.RoleExit)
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
	if err := s.validateTunnelTemplatePlan(request.Context(), record.Plan, template, true); err != nil {
		if errors.Is(err, errLineNodeOffline) || errors.Is(err, errLineAgentUpgrade) || errors.Is(err, errLineBindNotObserved) {
			s.writeRepositoryError(writer, err)
			return
		}
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	template, err = s.repository.CreateTunnelTemplate(request.Context(), template)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSessionNamed(request.Context(), request, session, "line.create", "line", template.ID, template.Name, "success", map[string]any{"type": lineTypeFor(template.PathMode)})
	view := tunnelViewFor(template, true)
	views := []tunnelView{view}
	if err := s.decorateTunnelViews(request.Context(), session, []store.TunnelTemplate{template}, views); err != nil {
		s.logger.Error("read line state after committed create", "line_id", template.ID, "error", err)
		view.markProjectionUnavailable()
	} else {
		view = views[0]
	}
	writeData(writer, http.StatusCreated, view)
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
	// Reject a stale editor before pausing any forwards that belong to tenants
	// removed by this request. Without this early precondition, the plan change
	// could commit and the later template CAS could fail, leaving a partial UX
	// operation.
	if input.ResourceVersion != existing.ResourceVersion {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}
	input = mergeTunnelUpdateInput(existing, input)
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
	immutableChanged := lineImmutableFieldsChanged(existing, template)
	if tunnelUsedByForward(record.Plan, lineID) && immutableChanged {
		writeError(writer, http.StatusConflict, "line_in_use", "这条线路已有转发在使用；不能修改类型、节点、入口 IP 或端口范围")
		return
	}
	if immutableChanged {
		cleanupTasks, cleanupErr := s.repository.ListForwardCleanupTasks(request.Context(), s.config.PlanID, "")
		if cleanupErr != nil {
			s.writeRepositoryError(writer, cleanupErr)
			return
		}
		for _, task := range cleanupTasks {
			if task.LineID == lineID && task.Status != "completed" && task.Status != "abandoned" {
				writeError(writer, http.StatusConflict, "line_cleanup_pending", "这条线路仍在清理旧转发；名称、客户端访问地址和授权可以修改，入口节点、绑定 IP 与端口范围需等待清理完成")
				return
			}
		}
	}
	if err := s.validateTunnelTemplatePlan(request.Context(), record.Plan, template, immutableChanged); err != nil {
		if errors.Is(err, errLineNodeOffline) || errors.Is(err, errLineAgentUpgrade) || errors.Is(err, errLineBindNotObserved) {
			s.writeRepositoryError(writer, err)
			return
		}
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
	s.auditSessionNamed(request.Context(), request, session, "line.update", "line", template.ID, template.Name, "success", map[string]any{"resource_version": template.ResourceVersion, "paused_forwards": paused})
	view := tunnelViewFor(template, true)
	views := []tunnelView{view}
	if err := s.decorateTunnelViews(request.Context(), session, []store.TunnelTemplate{template}, views); err != nil {
		s.logger.Error("read line state after committed update", "line_id", template.ID, "error", err)
		view.markProjectionUnavailable()
	} else {
		view = views[0]
	}
	writeData(writer, http.StatusOK, view)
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
	template, err := s.repository.TunnelTemplateByID(request.Context(), lineID)
	if err != nil {
		s.writeRepositoryError(writer, err)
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
	cleanupTasks, err := s.repository.ListForwardCleanupTasks(request.Context(), s.config.PlanID, "")
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	for _, task := range cleanupTasks {
		if task.LineID == lineID && task.Status != "completed" && task.Status != "abandoned" {
			writeError(writer, http.StatusConflict, "line_cleanup_pending", "这条线路仍有后台清理任务；节点确认清理后才能删除线路")
			return
		}
	}
	if err := s.repository.DeleteTunnelTemplate(request.Context(), lineID, expected); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSessionNamed(request.Context(), request, session, "line.delete", "line", lineID, template.Name, "success", nil)
	writer.WriteHeader(http.StatusNoContent)
}

func tunnelTemplateFromInput(id string, input tunnelInput, resourceVersion uint64) (store.TunnelTemplate, error) {
	if input.Enabled != nil && input.AllowNewForwards != nil && *input.Enabled != *input.AllowNewForwards {
		return store.TunnelTemplate{}, errors.New("enabled 与 allow_new_forwards 不能互相矛盾")
	}
	bindAddress := strings.TrimSpace(input.BindAddress)
	legacyAddress := strings.TrimSpace(input.ListenAddress)
	if bindAddress == "" {
		bindAddress = legacyAddress
	} else if legacyAddress != "" && legacyAddress != bindAddress {
		return store.TunnelTemplate{}, errors.New("bind_address 与兼容字段 listen_address 不能冲突")
	}
	address, err := netip.ParseAddr(bindAddress)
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
	accessHost := ""
	if input.AccessHost != nil {
		accessHost = *input.AccessHost
	}
	return (store.TunnelTemplate{
		ID: id, Name: input.Name, PathMode: pathMode, IngressNodeID: strings.TrimSpace(input.IngressNodeID), ExitNodeID: strings.TrimSpace(input.ExitNodeID),
		ListenAddress: address, AccessHost: accessHost, PortStart: input.PortStart, PortEnd: input.PortEnd, TenantIDs: input.TenantIDs,
		Enabled: enabled, ResourceVersion: resourceVersion,
	}).Canonical()
}

func mergeTunnelUpdateInput(existing store.TunnelTemplate, input tunnelInput) tunnelInput {
	if strings.TrimSpace(input.Name) == "" {
		input.Name = existing.Name
	}
	if strings.TrimSpace(input.Type) == "" {
		input.Type = lineTypeFor(existing.PathMode)
	}
	if strings.TrimSpace(input.IngressNodeID) == "" {
		input.IngressNodeID = existing.IngressNodeID
	}
	if existing.PathMode == spec.PathViaExit && strings.TrimSpace(input.ExitNodeID) == "" {
		input.ExitNodeID = existing.ExitNodeID
	}
	if strings.TrimSpace(input.BindAddress) == "" && strings.TrimSpace(input.ListenAddress) == "" {
		input.BindAddress = existing.ListenAddress.String()
	}
	if input.AccessHost == nil {
		value := existing.AccessHost
		input.AccessHost = &value
	}
	if input.PortStart == 0 {
		input.PortStart = existing.PortStart
	}
	if input.PortEnd == 0 {
		input.PortEnd = existing.PortEnd
	}
	if input.TenantIDs == nil {
		input.TenantIDs = append([]string(nil), existing.TenantIDs...)
	}
	if input.Enabled == nil && input.AllowNewForwards == nil {
		value := existing.Enabled
		input.AllowNewForwards = &value
	}
	return input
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

// validateTunnelTemplatePlan separates reference integrity from admission.
// Existing lines keep working when a node is disabled for new work or its
// advertised role/address policy changes; only a new line (or a topology/bind
// change to an unused line) has to pass the current admission policy.
func (s *Server) validateTunnelTemplatePlan(ctx context.Context, plan cluster.Plan, template store.TunnelTemplate, requireAdmission bool) error {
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
	if ingress == nil {
		return fmt.Errorf("入口节点 %s 不存在", template.IngressNodeID)
	}
	if requireAdmission && (!ingress.Enabled || !hasNodeRole(*ingress, cluster.RoleIngress)) {
		return fmt.Errorf("入口节点 %s 不可用于线路", template.IngressNodeID)
	}
	ownsListenAddress := false
	for _, address := range ingress.ListenIPs {
		if address.Unmap() == template.ListenAddress.Unmap() {
			ownsListenAddress = true
			break
		}
	}
	if requireAdmission && !ownsListenAddress {
		return fmt.Errorf("入口 IP %s 不属于所选入口节点", template.ListenAddress)
	}
	if template.PathMode == spec.PathDirect {
		if requireAdmission {
			return s.requireLineNodesReady(ctx, template)
		}
		return nil
	}
	if exit == nil {
		return fmt.Errorf("出口节点 %s 不存在", template.ExitNodeID)
	}
	if requireAdmission && (!exit.Enabled || !hasNodeRole(*exit, cluster.RoleExit)) {
		return fmt.Errorf("出口节点 %s 不可用于中转线路", template.ExitNodeID)
	}
	if !requireAdmission {
		return nil
	}
	fabricReady := false
	for _, first := range ingress.FabricLinks {
		if first.PeerNodeID != exit.ID {
			continue
		}
		for _, second := range exit.FabricLinks {
			if second.PeerNodeID == ingress.ID && second.Transport == first.Transport {
				fabricReady = true
				break
			}
		}
		if fabricReady {
			break
		}
	}
	if !fabricReady {
		return fmt.Errorf("入口节点 %s 与出口节点 %s 之间没有可用连接，请先完成节点连接配置", ingress.ID, exit.ID)
	}
	return s.requireLineNodesReady(ctx, template)
}

func (s *Server) requireLineNodesReady(ctx context.Context, template store.TunnelTemplate) error {
	nodes, err := s.listAllNodes(ctx)
	if err != nil {
		return err
	}
	byID := make(map[string]store.NodeSummary, len(nodes))
	for _, node := range nodes {
		byID[node.ID] = node
	}
	required := []string{template.IngressNodeID}
	if template.ExitNodeID != "" && template.ExitNodeID != template.IngressNodeID {
		required = append(required, template.ExitNodeID)
	}
	now := s.config.Now().UTC()
	for _, nodeID := range required {
		node, exists := byID[nodeID]
		if !exists || !s.nodeOnline(node, now) {
			return fmt.Errorf("%w: %s", errLineNodeOffline, nodeID)
		}
		if !nodeSupportsCurrentAgent(node) {
			return fmt.Errorf("%w: %s", errLineAgentUpgrade, nodeID)
		}
	}
	ingress := byID[template.IngressNodeID]
	bindObserved := false
	for _, observed := range ingress.ObservedAddresses {
		address, err := netip.ParseAddr(observed.Address)
		if err == nil && address.Unmap() == template.ListenAddress.Unmap() {
			bindObserved = true
			break
		}
	}
	if !bindObserved {
		return fmt.Errorf("%w: %s on %s", errLineBindNotObserved, template.ListenAddress, template.IngressNodeID)
	}
	return nil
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
