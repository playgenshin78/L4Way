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

var (
	errTenantManualListenPort = errors.New("tenant listen port must be allocated by the selected line")
	errLinePortPoolExhausted  = errors.New("line port pool exhausted")
	errLineNodeOffline        = errors.New("line node is offline")
	errLineAgentUpgrade       = errors.New("line node agent upgrade is required")
	errLineBindNotObserved    = errors.New("line bind address is not observed on ingress node")
)

type forwardEndpointPayload struct {
	Address string `json:"address"`
	Port    uint16 `json:"port"`
}

type forwardInput struct {
	TenantID  string                 `json:"tenant_id,omitempty"`
	LineID    string                 `json:"line_id,omitempty"`
	AutoPort  bool                   `json:"auto_port,omitempty"`
	Protocols []spec.Protocol        `json:"protocols"`
	Listen    spec.Endpoint          `json:"listen"`
	Target    forwardEndpointPayload `json:"target"`
	// Placement is derived solely from the selected line. These fields are
	// internal so a caller cannot override a line's topology.
	PathMode        spec.PathMode          `json:"-"`
	IngressNodeID   string                 `json:"-"`
	ExitNodeID      string                 `json:"-"`
	RateLimit       *spec.RateLimitSpec    `json:"rate_limit,omitempty"`
	TrafficQuota    *spec.TrafficQuotaSpec `json:"traffic_quota,omitempty"`
	ExpiresAt       *time.Time             `json:"expires_at,omitempty"`
	Enabled         *bool                  `json:"enabled,omitempty"`
	ResourceVersion uint64                 `json:"resource_version,omitempty"`
}

type forwardView struct {
	ID              string                 `json:"id"`
	TenantID        string                 `json:"tenant_id"`
	TenantName      string                 `json:"tenant_name"`
	LineID          string                 `json:"line_id,omitempty"`
	LineName        string                 `json:"line_name,omitempty"`
	Protocols       []spec.Protocol        `json:"protocols"`
	Listen          *spec.Endpoint         `json:"listen,omitempty"`
	BindEndpoint    *spec.Endpoint         `json:"bind_endpoint,omitempty"`
	AccessEndpoint  forwardEndpointPayload `json:"access_endpoint"`
	Target          forwardEndpointPayload `json:"target"`
	PathMode        spec.PathMode          `json:"path_mode,omitempty"`
	IngressNodeID   string                 `json:"ingress_node_id,omitempty"`
	IngressNodeName string                 `json:"ingress_node_name,omitempty"`
	ExitNodeID      string                 `json:"exit_node_id,omitempty"`
	ExitNodeName    string                 `json:"exit_node_name,omitempty"`
	RateLimit       *spec.RateLimitSpec    `json:"rate_limit,omitempty"`
	TrafficQuota    *spec.TrafficQuotaSpec `json:"traffic_quota,omitempty"`
	ExpiresAt       *time.Time             `json:"expires_at,omitempty"`
	Lifecycle       spec.Lifecycle         `json:"lifecycle"`
	ResourceVersion uint64                 `json:"resource_version"`
	Editable        bool                   `json:"editable"`
	PortEditable    bool                   `json:"port_editable"`
	PlanRevision    uint64                 `json:"plan_revision,omitempty"`
	ResourceState
}

// rolloutView deliberately contains only the state needed by the web console.
// Raw placement and desired-state data include node topology, so they must not
// be returned from a Tenant-facing forward mutation response.
type rolloutView struct {
	Scheduled bool   `json:"scheduled"`
	Revision  uint64 `json:"revision,omitempty"`
	LastError string `json:"last_error,omitempty"`
}

func rolloutViewFor(result store.ClusterApplyResult) rolloutView {
	return rolloutView{Scheduled: result.Scheduled, Revision: result.Revision, LastError: result.LastError}
}

func rolloutViewForSession(result store.ClusterApplyResult, session iam.Session) rolloutView {
	view := rolloutViewFor(result)
	if session.Account.Role == iam.RoleTenant {
		view.Revision = 0
	}
	return view
}

func (s *Server) handleListForwards(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	runtime, err := s.forwardRuntimeContext(request.Context())
	if err != nil {
		s.internalError(writer, "read forward runtime state", err)
		return
	}
	items := make([]forwardView, 0, len(record.Plan.Forwards))
	search := strings.ToLower(strings.TrimSpace(request.URL.Query().Get("search")))
	status := strings.TrimSpace(request.URL.Query().Get("status"))
	protocol := strings.ToLower(strings.TrimSpace(request.URL.Query().Get("protocol")))
	tenantFilter := strings.TrimSpace(request.URL.Query().Get("tenant_id"))
	lineFilter := strings.TrimSpace(request.URL.Query().Get("line_id"))
	// tenant_scope 把列表分成"管理员自用"和"租户的"两半。管理员两边都要管，
	// 混在一张表里既数不清也筛不出来。tenant_id 只能点名一个租户，表达不了"除自用外全部"。
	tenantScope := strings.TrimSpace(request.URL.Query().Get("tenant_scope"))
	for index := range record.Plan.Forwards {
		forward := record.Plan.Forwards[index]
		if session.Account.Role == iam.RoleTenant && forward.UserID != session.Account.TenantID {
			continue
		}
		view, err := viewForForward(record.Plan, index)
		if err != nil {
			s.internalError(writer, "render forward", err)
			return
		}
		view = s.decorateForwardView(request, view, runtime)
		if status != "" && string(view.Lifecycle) != status {
			continue
		}
		if tenantFilter != "" && view.TenantID != tenantFilter {
			continue
		}
		if tenantScope == "owner" && view.TenantID != ownerTenantID {
			continue
		}
		if tenantScope == "tenants" && view.TenantID == ownerTenantID {
			continue
		}
		if lineFilter != "" && view.LineID != lineFilter {
			continue
		}
		if protocol != "" {
			matched := false
			for _, candidate := range view.Protocols {
				if string(candidate) == protocol {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		if search != "" && !forwardMatchesSearch(view, search) {
			continue
		}
		items = append(items, view)
	}
	total := len(items)
	limit, offset := pagination(request)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	items = items[offset:end]
	payload := map[string]any{"items": items, "total": total, "limit": limit, "offset": offset}
	if session.Account.Role == iam.RoleOwner {
		payload["plan_id"] = record.Plan.ID
		payload["plan_revision"] = record.Plan.Revision
	}
	writeData(writer, http.StatusOK, payload)
}

// ownerTenantID 是管理员自用转发的租户哨兵值。它同时出现在归属判断、
// 线路授权和视图渲染里，之前每处都写成裸字面量 "owner"，
// 和 iam.RoleOwner 那个"角色"是两个概念，混在一起读很容易看错。
const ownerTenantID = "owner"

func forwardMatchesSearch(view forwardView, search string) bool {
	values := []string{
		view.ID, view.TenantID, view.TenantName, view.LineID, view.LineName,
		view.AccessEndpoint.Address, strconv.Itoa(int(view.AccessEndpoint.Port)),
		view.Target.Address, strconv.Itoa(int(view.Target.Port)),
	}
	for _, value := range values {
		if strings.Contains(strings.ToLower(value), search) {
			return true
		}
	}
	return false
}

func forwardAuditName(view forwardView) string {
	if view.AccessEndpoint.Address == "" || view.AccessEndpoint.Port == 0 {
		return view.ID
	}
	return fmt.Sprintf("%s:%d", view.AccessEndpoint.Address, view.AccessEndpoint.Port)
}

func (s *Server) forwardAuditResourceName(ctx context.Context, forward cluster.Forward) string {
	address := forward.Listen.Address.String()
	if forward.TunnelID != "" {
		if line, err := s.repository.TunnelTemplateByID(ctx, forward.TunnelID); err == nil && strings.TrimSpace(line.AccessHost) != "" {
			address = line.AccessHost
		}
	}
	if address == "" || forward.Listen.Port == 0 {
		return forward.ID
	}
	return fmt.Sprintf("%s:%d", address, forward.Listen.Port)
}

func (s *Server) handleGetForward(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	record, index, err := s.managementForward(request, session)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	view, err := viewForForward(record.Plan, index)
	if err != nil {
		s.internalError(writer, "render forward", err)
		return
	}
	runtime, err := s.forwardRuntimeContext(request.Context())
	if err != nil {
		s.internalError(writer, "read forward runtime state", err)
		return
	}
	view = s.decorateForwardView(request, view, runtime)
	writeData(writer, http.StatusOK, view)
}

func (s *Server) handleCreateForward(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input forwardInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.ResourceVersion != 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "resource_version must be omitted when creating a forward")
		return
	}
	session := sessionFromContext(request.Context())
	tenantID, err := s.forwardTenantID(request, session, input.TenantID, true)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if session.Account.Role == iam.RoleTenant && tenantManagedForwardFields(input) {
		writeError(writer, http.StatusForbidden, "forbidden", "限速、流量配额和到期时间由管理员管理")
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	input.LineID = strings.TrimSpace(input.LineID)
	if input.LineID == "" {
		writeError(writer, http.StatusBadRequest, "line_required", "请选择线路")
		return
	}
	input, err = s.resolveTunnelForwardInput(request.Context(), session, tenantID, record.Plan, input)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	target, err := s.resolveForwardTarget(request.Context(), input.Target)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	forwardID, err := iam.NewID("fwd")
	if err != nil {
		s.internalError(writer, "generate forward identity", err)
		return
	}
	/*
	 * 租户账号有到期时间时，转发也必须有一个不晚于它的到期时间（见
	 * iam.Policy.AuthorizeForward）。表单里这一项默认留空，于是给一个有
	 * 有效期的租户建转发必然失败，而报错说的是「到期时间不能晚于账号到期
	 * 时间」——用户根本没填，那句话对不上他做的事。
	 *
	 * 留空就继承租户的到期时间：这是唯一合理的默认值，也让这条约束
	 * 从「一道会拌倒人的坎」变成「你不管它它就是对的」。显式填了的仍然
	 * 按填的走，超出账号有效期时照常拒绝。
	 */
	if input.ExpiresAt == nil && tenantID != ownerTenantID {
		if tenant, tenantErr := s.repository.TenantByID(request.Context(), tenantID); tenantErr == nil && tenant.ExpiresAt != nil {
			inherited := *tenant.ExpiresAt
			input.ExpiresAt = &inherited
		}
	}
	forward, pool, err := buildManagementForward(forwardID, tenantID, input, target, 1)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if relayUDPTargetIsExitListenIP(record.Plan, forward, target) {
		writeError(writer, http.StatusBadRequest, "relay_udp_local_target", "中转 UDP 的目标不能是出口节点自身 IP；请使用独立目标地址，或仅启用 TCP")
		return
	}
	if err := validateManagementListenIP(record.Plan, forward); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := s.authorizeForward(request, session, forward, pool.Backends[0].Target, tenantForwardCount(record.Plan, tenantID)); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	plan := record.Plan.Canonical()
	if err := s.syncManagedUserPolicy(request, &plan, tenantID); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	plan.Forwards = append(plan.Forwards, forward)
	plan.BackendPools = append(plan.BackendPools, pool)
	if forward.PathMode == spec.PathViaExit {
		if err := ensureRelayServiceCIDR(&plan); err != nil {
			writeError(writer, http.StatusConflict, "relay_address_unavailable", err.Error())
			return
		}
	}
	plan.Revision = record.MaximumRevision + 1
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	index := forwardIndex(plan, forwardID)
	view, err := viewForForward(plan, index)
	if err != nil {
		s.internalError(writer, "render created forward", err)
		return
	}
	view = s.decorateForwardMutationView(request, view)
	s.auditSessionNamed(request.Context(), request, session, "forward.create", "forward", forwardID, forwardAuditName(view), "success", map[string]any{"plan_revision": plan.Revision, "rollout_id": result.RolloutID})
	writeData(writer, http.StatusCreated, map[string]any{"forward": view, "rollout": rolloutViewForSession(result, session)})
}

func (s *Server) handleUpdateForward(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input forwardInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.ResourceVersion == 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "resource_version is required")
		return
	}
	session := sessionFromContext(request.Context())
	record, index, err := s.managementForward(request, session)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	existing := record.Plan.Forwards[index]
	if input.ResourceVersion != existing.ResourceVersion {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}
	// Lifecycle-only updates avoid rewriting a target just to pause or resume.
	lifecycleOnly := input.Enabled != nil && bareLifecycleInput(input)
	if input.TenantID != "" && input.TenantID != existing.UserID {
		s.writeRepositoryError(writer, iam.ErrForbidden)
		return
	}
	if existing.Lifecycle == spec.LifecycleDraining || existing.Lifecycle == spec.LifecycleForceDeleting {
		s.writeRepositoryError(writer, fmt.Errorf("%w: deleting forwards cannot be edited", iam.ErrConflict))
		return
	}
	if existing.TunnelID == "" {
		writeError(writer, http.StatusConflict, "line_required", "该转发未关联线路，无法继续管理")
		return
	}
	if requested := strings.TrimSpace(input.LineID); requested != "" && requested != existing.TunnelID {
		writeError(writer, http.StatusBadRequest, "invalid_request", "已创建的转发不能更换线路")
		return
	}
	requestedPort := input.Listen.Port
	requestedAddress := input.Listen.Address
	requestedAutoPort := input.AutoPort
	portOnly := (requestedPort != 0 || requestedAutoPort) && barePortUpdateInput(input)
	input = lockedLineForwardInput(existing, input)
	if requestedAddress.IsValid() && requestedAddress.Unmap() != existing.Listen.Address.Unmap() {
		writeError(writer, http.StatusBadRequest, "invalid_request", "入口地址由线路管理，转发只能修改入口端口")
		return
	}
	if requestedPort != 0 || requestedAutoPort {
		port, err := s.resolveExistingForwardPort(request.Context(), session, record.Plan, existing, requestedPort, requestedAutoPort)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		input.Listen.Port = port
	}
	if portOnly {
		if input.Listen.Port == existing.Listen.Port {
			view, viewErr := viewForForward(record.Plan, index)
			if viewErr != nil {
				s.internalError(writer, "render unchanged forward port", viewErr)
				return
			}
			runtime, runtimeErr := s.forwardRuntimeContext(request.Context())
			if runtimeErr != nil {
				s.internalError(writer, "read forward runtime state", runtimeErr)
				return
			}
			view = s.decorateForwardView(request, view, runtime)
			writeData(writer, http.StatusOK, map[string]any{"forward": view, "rollout": rolloutViewForSession(store.ClusterApplyResult{}, session)})
			return
		}
		updated := existing
		updated.Listen.Port = input.Listen.Port
		updated.ResourceVersion++
		plan := record.Plan.Canonical()
		plan.Forwards[index] = updated
		plan.Revision = record.MaximumRevision + 1
		result, applyErr := s.applyManagementPlan(request, session, plan)
		if applyErr != nil {
			s.writeRepositoryError(writer, applyErr)
			return
		}
		view, viewErr := viewForForward(plan, index)
		if viewErr != nil {
			s.internalError(writer, "render updated forward port", viewErr)
			return
		}
		view = s.decorateForwardMutationView(request, view)
		s.auditSessionNamed(request.Context(), request, session, "forward.port.update", "forward", existing.ID, forwardAuditName(view), "success", map[string]any{
			"previous_port": existing.Listen.Port, "listen_port": updated.Listen.Port,
			"plan_revision": plan.Revision, "rollout_id": result.RolloutID,
		})
		writeData(writer, http.StatusOK, map[string]any{"forward": view, "rollout": rolloutViewForSession(result, session)})
		return
	}
	if session.Account.Role == iam.RoleTenant {
		if tenantManagedForwardFields(input) {
			writeError(writer, http.StatusForbidden, "forbidden", "限速、流量配额和到期时间由管理员管理")
			return
		}
		// A tenant may edit its target and protocol, but cannot remove or loosen
		// an Owner-defined per-forward cap through a handcrafted API request.
		input.RateLimit = existing.RateLimit
		input.TrafficQuota = existing.TrafficQuota
		input.ExpiresAt = existing.ExpiresAt
	}
	if lifecycleOnly {
		updated := existing
		updated.DrainDeadline = nil
		// An explicit operator action always takes ownership of a paused
		// forward. Do not later revive it because an old monthly quota window
		// changed.
		updated.QuotaPausePeriodStart = nil
		if *input.Enabled {
			poolIndex, _ := editablePool(record.Plan, existing.BackendPoolID)
			if poolIndex < 0 || len(record.Plan.BackendPools[poolIndex].Backends) == 0 {
				s.writeRepositoryError(writer, fmt.Errorf("%w: this forward has no usable backend pool", iam.ErrConflict))
				return
			}
			updated.Lifecycle = spec.LifecycleActive
			count := tenantForwardCount(record.Plan, existing.UserID)
			if count != 0 {
				count--
			}
			if err := s.authorizeForward(request, session, updated, record.Plan.BackendPools[poolIndex].Backends[0].Target, count); err != nil {
				s.writeRepositoryError(writer, err)
				return
			}
		} else {
			updated.Lifecycle = spec.LifecyclePaused
		}
		updated.ResourceVersion++
		plan := record.Plan.Canonical()
		plan.Forwards[index] = updated
		plan.Revision = record.MaximumRevision + 1
		result, err := s.applyManagementPlan(request, session, plan)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		view, err := viewForForward(plan, index)
		if err != nil {
			s.internalError(writer, "render updated forward", err)
			return
		}
		view = s.decorateForwardMutationView(request, view)
		s.auditSessionNamed(request.Context(), request, session, "forward.update", "forward", existing.ID, forwardAuditName(view), "success", map[string]any{"plan_revision": plan.Revision, "rollout_id": result.RolloutID, "lifecycle_only": true})
		writeData(writer, http.StatusOK, map[string]any{"forward": view, "rollout": rolloutViewForSession(result, session)})
		return
	}
	poolIndex, editable := editablePool(record.Plan, existing.BackendPoolID)
	if poolIndex < 0 {
		s.writeRepositoryError(writer, fmt.Errorf("%w: this forward uses a shared or multi-target backend pool", iam.ErrConflict))
		return
	}
	if !editable {
		s.writeRepositoryError(writer, fmt.Errorf("%w: this forward cannot be edited because its target pool is no longer dedicated", iam.ErrConflict))
		return
	}
	target, err := s.resolveForwardTarget(request.Context(), input.Target)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	updated, _, err := buildManagementForward(existing.ID, existing.UserID, input, target, existing.ResourceVersion+1)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	updated.BackendPoolID = existing.BackendPoolID
	if relayUDPTargetIsExitListenIP(record.Plan, updated, target) {
		writeError(writer, http.StatusBadRequest, "relay_udp_local_target", "中转 UDP 的目标不能是出口节点自身 IP；请使用独立目标地址，或仅启用 TCP")
		return
	}
	if input.Enabled == nil {
		updated.Lifecycle = existing.Lifecycle
	}
	count := tenantForwardCount(record.Plan, existing.UserID)
	if count != 0 {
		count--
	}
	if err := s.authorizeForward(request, session, updated, target, count); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	plan := record.Plan.Canonical()
	if err := s.syncManagedUserPolicy(request, &plan, existing.UserID); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	plan.Forwards[index] = updated
	pool := plan.BackendPools[poolIndex]
	pool.ResourceVersion++
	pool.Backends[0].Target = target
	pool.Backends[0].ResourceVersion++
	plan.BackendPools[poolIndex] = pool
	plan.Revision = record.MaximumRevision + 1
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	view, err := viewForForward(plan, index)
	if err != nil {
		s.internalError(writer, "render updated forward", err)
		return
	}
	view = s.decorateForwardMutationView(request, view)
	s.auditSessionNamed(request.Context(), request, session, "forward.update", "forward", existing.ID, forwardAuditName(view), "success", map[string]any{"plan_revision": plan.Revision, "rollout_id": result.RolloutID})
	writeData(writer, http.StatusOK, map[string]any{"forward": view, "rollout": rolloutViewForSession(result, session)})
}

func (s *Server) handleDeleteForward(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	session := sessionFromContext(request.Context())
	expected, err := strconv.ParseUint(request.URL.Query().Get("resource_version"), 10, 64)
	if err != nil || expected == 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "resource_version query parameter is required")
		return
	}
	record, index, err := s.managementForward(request, session)
	if err != nil {
		if errors.Is(err, iam.ErrNotFound) {
			userID := ""
			if session.Account.Role == iam.RoleTenant {
				userID = session.Account.TenantID
			}
			tasks, listErr := s.repository.ListForwardCleanupTasks(request.Context(), s.config.PlanID, userID)
			if listErr != nil {
				s.writeRepositoryError(writer, listErr)
				return
			}
			for _, task := range tasks {
				if task.ForwardID != request.PathValue("forwardID") {
					continue
				}
				if task.ResourceVersion != expected {
					s.writeRepositoryError(writer, iam.ErrConflict)
					return
				}
				view := cleanupOperationViewFor(task, session.Account.Role == iam.RoleOwner)
				s.decorateCleanupAccessEndpoint(request.Context(), &view)
				status := http.StatusAccepted
				if task.Status == "completed" || task.Status == "abandoned" {
					status = http.StatusOK
				}
				writeData(writer, status, map[string]any{"cleanup_task": view, "idempotent": true})
				return
			}
		}
		s.writeRepositoryError(writer, err)
		return
	}
	forward := record.Plan.Forwards[index]
	auditResourceName := s.forwardAuditResourceName(request.Context(), forward)
	if expected != forward.ResourceVersion {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}
	mode := strings.ToLower(strings.TrimSpace(request.URL.Query().Get("mode")))
	if mode == "" {
		mode = "drain"
	}
	now := s.config.Now().UTC()
	switch mode {
	case "force":
		plan := planWithoutForward(record.Plan, index)
		plan.Revision = record.MaximumRevision + 1
		cleanupID, err := store.NewForwardCleanupID()
		if err != nil {
			s.internalError(writer, "generate cleanup identity", err)
			return
		}
		actor := string(session.Account.Role) + ":" + session.Account.Username
		result, task, err := s.repository.ApplyClusterPlanWithForwardCleanup(request.Context(), plan, actor, store.ForwardCleanupRequest{
			ID: cleanupID, PlanID: plan.ID, Forward: forward, Mode: "force",
		})
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		s.auditSessionNamed(request.Context(), request, session, "forward.delete.force", "forward", forward.ID, auditResourceName, "success", map[string]any{
			"plan_revision": plan.Revision, "rollout_id": result.RolloutID, "cleanup_task_id": task.ID,
		})
		cleanupView := cleanupOperationViewFor(task, session.Account.Role == iam.RoleOwner)
		s.decorateCleanupAccessEndpoint(request.Context(), &cleanupView)
		writeData(writer, http.StatusAccepted, map[string]any{"cleanup_task": cleanupView, "rollout": rolloutViewForSession(result, session)})
		return
	case "drain":
		drainSeconds := uint64(300)
		if raw := strings.TrimSpace(request.URL.Query().Get("drain_seconds")); raw != "" {
			drainSeconds, err = strconv.ParseUint(raw, 10, 32)
			if err != nil || drainSeconds < 30 || drainSeconds > 86_400 {
				writeError(writer, http.StatusBadRequest, "invalid_request", "drain_seconds must be between 30 and 86400")
				return
			}
		}
		deadline := now.Add(time.Duration(drainSeconds) * time.Second)
		forward.Lifecycle = spec.LifecycleDraining
		forward.DrainDeadline = &deadline
	default:
		writeError(writer, http.StatusBadRequest, "invalid_request", "delete mode must be drain or force")
		return
	}
	forward.ResourceVersion++
	plan := record.Plan.Canonical()
	plan.Forwards[index] = forward
	plan.Revision = record.MaximumRevision + 1
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	view, err := viewForForward(plan, index)
	if err != nil {
		s.internalError(writer, "render deleting forward", err)
		return
	}
	view = s.decorateForwardMutationView(request, view)
	s.auditSessionNamed(request.Context(), request, session, "forward.delete."+mode, "forward", forward.ID, auditResourceName, "success", map[string]any{"plan_revision": plan.Revision, "rollout_id": result.RolloutID})
	writeData(writer, http.StatusAccepted, map[string]any{"forward": view, "rollout": rolloutViewForSession(result, session)})
}

func (s *Server) handleListOperations(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	userID := ""
	if session.Account.Role == iam.RoleTenant {
		userID = session.Account.TenantID
	}
	tasks, err := s.repository.ListForwardCleanupTasks(request.Context(), s.config.PlanID, userID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	lines, err := s.repository.ListTunnelTemplates(request.Context(), "")
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	linesByID := make(map[string]store.TunnelTemplate, len(lines))
	for _, line := range lines {
		linesByID[line.ID] = line
	}
	cleanupViews := make([]cleanupOperationView, 0, len(tasks))
	for _, task := range tasks {
		view := cleanupOperationViewFor(task, session.Account.Role == iam.RoleOwner)
		if line, exists := linesByID[task.LineID]; exists {
			view.AccessEndpoint = forwardEndpointPayload{Address: line.AccessHost, Port: task.ListenPort}
		}
		cleanupViews = append(cleanupViews, view)
	}
	rollouts := []rolloutOperationView{}
	if session.Account.Role == iam.RoleOwner {
		storedRollouts, listErr := s.repository.ListClusterRolloutOperations(request.Context(), s.config.PlanID, 100)
		err = listErr
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		rollouts = make([]rolloutOperationView, 0, len(storedRollouts))
		for _, rollout := range storedRollouts {
			rollouts = append(rollouts, rolloutOperationViewFor(rollout))
		}
	}
	writeData(writer, http.StatusOK, map[string]any{"items": cleanupViews, "cleanup_tasks": cleanupViews, "rollouts": rollouts})
}

type rolloutOperationView struct {
	ID             int64                               `json:"id"`
	Kind           string                              `json:"kind"`
	ResourceType   string                              `json:"resource_type"`
	ResourceID     string                              `json:"resource_id"`
	Revision       uint64                              `json:"revision"`
	Action         string                              `json:"action"`
	Status         string                              `json:"status"`
	CurrentStage   int                                 `json:"current_stage"`
	Wave           string                              `json:"wave,omitempty"`
	Phase          string                              `json:"phase,omitempty"`
	PendingNodes   int                                 `json:"pending_nodes"`
	AppliedNodes   int                                 `json:"applied_nodes"`
	FailedNodes    int                                 `json:"failed_nodes"`
	FailureMessage string                              `json:"failure_message,omitempty"`
	Nodes          []store.ClusterRolloutOperationNode `json:"nodes,omitempty"`
	CreatedAt      time.Time                           `json:"created_at"`
	UpdatedAt      time.Time                           `json:"updated_at"`
	CompletedAt    *time.Time                          `json:"completed_at,omitempty"`
	ResourceState
}

func rolloutOperationViewFor(operation store.ClusterRolloutOperation) rolloutOperationView {
	view := rolloutOperationView{
		ID: operation.ID, Kind: "cluster_rollout", ResourceType: "plan", ResourceID: operation.PlanID,
		Revision: operation.Revision, Action: operation.Action, Status: operation.Status, CurrentStage: operation.CurrentStage,
		Wave: operation.Wave, Phase: operation.Phase, PendingNodes: operation.PendingNodes, AppliedNodes: operation.AppliedNodes,
		FailedNodes: operation.FailedNodes, FailureMessage: operation.FailureMessage, Nodes: operation.Nodes,
		CreatedAt: operation.CreatedAt, UpdatedAt: operation.UpdatedAt, CompletedAt: operation.CompletedAt,
		ResourceState: newResourceState("revision_active"),
	}
	view.Reachability = stateNotApplicable
	view.SyncStatus = syncSyncing
	view.OperationStatus = operationSyncing
	switch operation.Status {
	case "completed":
		view.SyncStatus = syncInSync
		view.OperationStatus = operationCompleted
	case "rolled_back":
		view.DesiredStatus = "rolled_back"
		view.SyncStatus = syncInSync
		view.OperationStatus = operationCompleted
	case "failed":
		view.SyncStatus = syncError
		view.OperationStatus = operationFailed
	}
	return view
}

type cleanupOperationView struct {
	ID              string                     `json:"id"`
	Kind            string                     `json:"kind"`
	ResourceType    string                     `json:"resource_type"`
	ResourceID      string                     `json:"resource_id"`
	LineID          string                     `json:"line_id"`
	Mode            string                     `json:"mode"`
	Status          string                     `json:"status"`
	AccessEndpoint  forwardEndpointPayload     `json:"access_endpoint"`
	ListenAddress   string                     `json:"listen_address,omitempty"`
	ListenPort      uint16                     `json:"listen_port,omitempty"`
	Protocols       []spec.Protocol            `json:"protocols"`
	PendingNodes    int                        `json:"pending_nodes"`
	AppliedNodes    int                        `json:"applied_nodes"`
	Nodes           []store.ForwardCleanupNode `json:"nodes,omitempty"`
	LastError       string                     `json:"last_error,omitempty"`
	ResourceVersion uint64                     `json:"resource_version"`
	CreatedAt       time.Time                  `json:"created_at"`
	UpdatedAt       time.Time                  `json:"updated_at"`
	CompletedAt     *time.Time                 `json:"completed_at,omitempty"`
	ResourceState
}

func cleanupOperationViewFor(task store.ForwardCleanupTask, owner bool) cleanupOperationView {
	view := cleanupOperationView{
		ID: task.ID, Kind: "forward_cleanup", ResourceType: "forward", ResourceID: task.ForwardID, LineID: task.LineID,
		Mode: task.Mode, Status: task.Status, ResourceState: newResourceState("deleted"),
		Protocols: append([]spec.Protocol(nil), task.Protocols...), PendingNodes: task.PendingNodes, AppliedNodes: task.AppliedNodes,
		LastError: task.LastError, ResourceVersion: task.ResourceVersion,
		CreatedAt: task.CreatedAt, UpdatedAt: task.UpdatedAt, CompletedAt: task.CompletedAt,
	}
	view.SyncStatus = syncSyncing
	view.OperationStatus = operationCleaning
	view.Reachability = stateNotApplicable
	if owner {
		view.ListenAddress = task.ListenAddress
		view.ListenPort = task.ListenPort
		view.Nodes = append([]store.ForwardCleanupNode(nil), task.Nodes...)
	}
	switch task.Status {
	case "completed":
		view.SyncStatus = syncInSync
		view.OperationStatus = operationCompleted
	case "abandoned":
		view.SyncStatus = syncNotConfirmed
		view.OperationStatus = operationAbandoned
		view.block("residual_rules_may_remain")
	case "failed":
		view.SyncStatus = syncError
		view.OperationStatus = operationFailed
		view.block("cleanup_failed")
		for _, node := range task.Nodes {
			if node.ErrorCode == "agent_upgrade_required" || node.ErrorCode == "APPLY_ERROR_CODE_UNSUPPORTED_CAPABILITY" {
				view.OperationStatus = operationUpgradeRequired
				view.block("agent_upgrade_required")
				break
			}
		}
		if owner {
			view.allow("abandon")
		}
	default:
		if owner && task.PendingNodes != 0 {
			view.allow("abandon")
		}
	}
	return view
}

func (s *Server) decorateCleanupAccessEndpoint(ctx context.Context, view *cleanupOperationView) {
	line, err := s.repository.TunnelTemplateByID(ctx, view.LineID)
	if err == nil {
		view.AccessEndpoint = forwardEndpointPayload{Address: line.AccessHost, Port: view.ListenPort}
		return
	}
	if errors.Is(err, iam.ErrNotFound) {
		return
	}
	s.logger.Error("read cleanup access endpoint after committed mutation", "operation_id", view.ID, "error", err)
	view.markProjectionUnavailable()
}

func (s *Server) handleAbandonOperation(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input struct {
		ConfirmResidualRules bool `json:"confirm_residual_rules"`
	}
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !input.ConfirmResidualRules {
		writeError(writer, http.StatusBadRequest, "confirmation_required", "必须确认离线节点上可能残留转发规则")
		return
	}
	taskID := strings.TrimSpace(request.PathValue("operationID"))
	if err := spec.ValidateIdentifier("operation_id", taskID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	task, err := s.repository.AbandonForwardCleanupTask(request.Context(), taskID, s.config.Now().UTC())
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "forward.cleanup.abandon", "forward", task.ForwardID, "success", map[string]any{
		"cleanup_task_id": task.ID, "residual_rules_may_remain": true,
	})
	writeData(writer, http.StatusOK, cleanupOperationViewFor(task, true))
}

func (s *Server) managementForward(request *http.Request, session iam.Session) (store.ActiveClusterPlan, int, error) {
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		return store.ActiveClusterPlan{}, -1, err
	}
	index := forwardIndex(record.Plan, request.PathValue("forwardID"))
	if index < 0 {
		return store.ActiveClusterPlan{}, -1, iam.ErrNotFound
	}
	if session.Account.Role == iam.RoleTenant && record.Plan.Forwards[index].UserID != session.Account.TenantID {
		return store.ActiveClusterPlan{}, -1, iam.ErrForbidden
	}
	return record, index, nil
}

func (s *Server) forwardTenantID(request *http.Request, session iam.Session, requested string, requireActive bool) (string, error) {
	requested = strings.TrimSpace(requested)
	if session.Account.Role == iam.RoleTenant {
		if requested != "" && requested != session.Account.TenantID {
			return "", iam.ErrForbidden
		}
		return session.Account.TenantID, nil
	}
	if requested == "" {
		return ownerTenantID, nil
	}
	if err := iam.ValidateInternalID("tenant_id", requested); err != nil {
		return "", err
	}
	if requested == ownerTenantID {
		return requested, nil
	}
	tenant, err := s.repository.TenantByID(request.Context(), requested)
	if err != nil {
		return "", err
	}
	if requireActive && (tenant.Status != iam.StatusActive || tenant.ExpiresAt != nil && !s.config.Now().UTC().Before(*tenant.ExpiresAt)) {
		// 说清是"那个租户"的状态问题，不是操作者没权限——管理员看到
		// 一句笼统的"没有权限"只会去翻自己的角色，翻不出任何东西。
		reason := "该租户账号已被禁用"
		if tenant.Status == iam.StatusActive {
			reason = "该租户账号已过期"
		}
		return "", fmt.Errorf("%w: %s，请先在租户页恢复后再操作", iam.ErrForbidden, reason)
	}
	return requested, nil
}

func (s *Server) authorizeForward(request *http.Request, session iam.Session, forward cluster.Forward, target spec.Endpoint, currentCount uint32) error {
	if session.Account.Role == iam.RoleOwner && forward.UserID == ownerTenantID {
		return nil
	}
	if session.Account.Role == iam.RoleTenant && forward.UserID != session.Account.TenantID {
		return iam.ErrForbidden
	}
	tenant, err := s.repository.TenantByID(request.Context(), forward.UserID)
	if err != nil {
		return err
	}
	policy, err := s.repository.TenantPolicy(request.Context(), forward.UserID)
	if err != nil {
		return err
	}
	resolved := spec.ForwardSpec{
		ID: forward.ID, UserID: forward.UserID, Protocols: forward.Protocols, Listen: forward.Listen, Target: target,
		PathMode: forward.PathMode, SNAT: forward.SNAT, RateLimit: forward.RateLimit, TrafficQuota: forward.TrafficQuota,
		ExpiresAt: forward.ExpiresAt, Lifecycle: forward.Lifecycle, ResourceVersion: forward.ResourceVersion,
	}
	if len(forward.Ingress.NodeIDs) == 1 {
		resolved.IngressNodeID = forward.Ingress.NodeIDs[0]
	}
	if forward.Exit != nil && len(forward.Exit.NodeIDs) == 1 {
		resolved.ExitNodeID = forward.Exit.NodeIDs[0]
	}
	return policy.AuthorizeForward(resolved, currentCount, tenant.ExpiresAt, s.config.Now().UTC())
}

func (s *Server) applyManagementPlan(request *http.Request, session iam.Session, plan cluster.Plan) (store.ClusterApplyResult, error) {
	actor := string(session.Account.Role) + ":" + session.Account.Username
	return s.repository.ApplyClusterPlan(request.Context(), plan, actor)
}

func buildManagementForward(id, tenantID string, input forwardInput, target spec.Endpoint, resourceVersion uint64) (cluster.Forward, cluster.BackendPool, error) {
	if err := iam.ValidateInternalID("forward_id", id); err != nil {
		return cluster.Forward{}, cluster.BackendPool{}, err
	}
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return cluster.Forward{}, cluster.BackendPool{}, err
	}
	if len(input.Protocols) == 0 {
		return cluster.Forward{}, cluster.BackendPool{}, errors.New("protocols must not be empty")
	}
	if err := iam.ValidateInternalID("ingress_node_id", input.IngressNodeID); err != nil {
		return cluster.Forward{}, cluster.BackendPool{}, err
	}
	forward := cluster.Forward{
		ID: id, UserID: tenantID, TunnelID: strings.TrimSpace(input.LineID), Protocols: append([]spec.Protocol(nil), input.Protocols...), Listen: input.Listen,
		PathMode: input.PathMode, Ingress: cluster.NodeSelector{NodeIDs: []string{input.IngressNodeID}},
		BackendPoolID: "pool_" + id, SNAT: spec.SNATSpec{Mode: spec.SNATMasquerade}, RateLimit: input.RateLimit,
		TrafficQuota: input.TrafficQuota, ExpiresAt: input.ExpiresAt, Lifecycle: spec.LifecycleActive, ResourceVersion: resourceVersion,
	}
	if input.Enabled != nil && !*input.Enabled {
		forward.Lifecycle = spec.LifecyclePaused
	}
	switch input.PathMode {
	case spec.PathDirect:
		if strings.TrimSpace(input.ExitNodeID) != "" {
			return cluster.Forward{}, cluster.BackendPool{}, errors.New("exit_node_id must be empty for direct forwarding")
		}
	case spec.PathViaExit:
		if err := iam.ValidateInternalID("exit_node_id", input.ExitNodeID); err != nil {
			return cluster.Forward{}, cluster.BackendPool{}, err
		}
		forward.Exit = &cluster.NodeSelector{NodeIDs: []string{input.ExitNodeID}}
		forward.FailureDomainPolicy = cluster.FailureDomainAny
	default:
		return cluster.Forward{}, cluster.BackendPool{}, errors.New("path_mode must be direct or via_exit")
	}
	pool := cluster.BackendPool{
		ID: forward.BackendPoolID, ResourceVersion: resourceVersion,
		Backends: []cluster.Backend{{ID: "primary", Target: target, Priority: 1, ResourceVersion: resourceVersion}},
	}
	return forward, pool, nil
}

// ensureRelayServiceCIDR makes the first relay forward self-contained. The
// service VIP range is internal infrastructure, so a tenant should never need
// to understand or configure it just to use an Owner-provided relay line.
func ensureRelayServiceCIDR(plan *cluster.Plan) error {
	if len(plan.ServiceCIDRs) != 0 {
		return nil
	}
	for subnet := 0; subnet <= 255; subnet++ {
		candidate := netip.PrefixFrom(netip.AddrFrom4([4]byte{10, 253, byte(subnet), 0}), 24)
		if !relayServiceCIDRConflicts(*plan, candidate) {
			plan.ServiceCIDRs = []netip.Prefix{candidate}
			return nil
		}
	}
	return errors.New("系统无法为中转线路分配内部地址，请联系管理员检查节点、连接和目标网段")
}

func relayServiceCIDRConflicts(plan cluster.Plan, candidate netip.Prefix) bool {
	contains := func(address netip.Addr) bool {
		return address.IsValid() && candidate.Contains(address.Unmap())
	}
	for _, node := range plan.Nodes {
		for _, address := range node.ListenIPs {
			if contains(address) {
				return true
			}
		}
		for _, link := range node.FabricLinks {
			local := link.LocalAddress.Masked()
			if (local.IsValid() && (candidate.Contains(local.Addr().Unmap()) || local.Contains(candidate.Addr().Unmap()))) || contains(link.PeerAddress) {
				return true
			}
		}
	}
	for _, pool := range plan.BackendPools {
		for _, backend := range pool.Backends {
			if contains(backend.Target.Address) || backend.ProbeEndpoint != nil && contains(backend.ProbeEndpoint.Address) {
				return true
			}
		}
	}
	for _, forward := range plan.Forwards {
		if contains(forward.Listen.Address) || forward.SNAT.Address != nil && contains(*forward.SNAT.Address) {
			return true
		}
	}
	return false
}

func tenantManagedForwardFields(input forwardInput) bool {
	return input.RateLimit != nil || input.TrafficQuota != nil || input.ExpiresAt != nil
}

func viewForForward(plan cluster.Plan, forwardIndex int) (forwardView, error) {
	if forwardIndex < 0 || forwardIndex >= len(plan.Forwards) {
		return forwardView{}, iam.ErrNotFound
	}
	forward := plan.Forwards[forwardIndex]
	if strings.TrimSpace(forward.TunnelID) == "" {
		return forwardView{}, errors.New("forward is missing its line")
	}
	poolIndex, editable := editablePool(plan, forward.BackendPoolID)
	if poolIndex < 0 || len(plan.BackendPools[poolIndex].Backends) == 0 {
		return forwardView{}, fmt.Errorf("forward %s references an empty or missing backend pool", forward.ID)
	}
	listen := forward.Listen
	view := forwardView{
		ID: forward.ID, TenantID: forward.UserID, LineID: forward.TunnelID, Protocols: append([]spec.Protocol(nil), forward.Protocols...),
		Listen: &listen, BindEndpoint: &listen, Target: forwardTargetPayload(plan.BackendPools[poolIndex].Backends[0].Target), PathMode: forward.PathMode,
		RateLimit: forward.RateLimit, TrafficQuota: forward.TrafficQuota, ExpiresAt: forward.ExpiresAt,
		Lifecycle: forward.Lifecycle, ResourceVersion: forward.ResourceVersion, Editable: editable, PortEditable: true, PlanRevision: plan.Revision,
		ResourceState: newResourceState(string(forward.Lifecycle)),
	}
	view.allow("edit_port", "pause", "delete")
	if editable {
		view.AllowedActions = appendUniqueStateValues([]string{"edit"}, view.AllowedActions...)
	}
	if forward.Lifecycle == spec.LifecyclePaused {
		view.AllowedActions = []string{"edit_port", "resume", "delete"}
		if editable {
			view.AllowedActions = appendUniqueStateValues([]string{"edit"}, view.AllowedActions...)
		}
	}
	if forward.Lifecycle == spec.LifecycleDraining || forward.Lifecycle == spec.LifecycleForceDeleting {
		view.Editable = false
		view.PortEditable = false
		view.AllowedActions = []string{"force_delete"}
	}
	if len(forward.Ingress.NodeIDs) == 1 {
		view.IngressNodeID = forward.Ingress.NodeIDs[0]
		view.IngressNodeName = view.IngressNodeID
	}
	if forward.Exit != nil && len(forward.Exit.NodeIDs) == 1 {
		view.ExitNodeID = forward.Exit.NodeIDs[0]
		view.ExitNodeName = view.ExitNodeID
	}
	return view, nil
}

func (s *Server) resolveForwardTarget(ctx context.Context, input forwardEndpointPayload) (spec.Endpoint, error) {
	value := strings.TrimSpace(input.Address)
	if value == "" {
		return spec.Endpoint{}, errors.New("请输入目标 IPv4 地址或域名")
	}
	if input.Port == 0 {
		return spec.Endpoint{}, errors.New("目标端口必须在 1 到 65535 之间")
	}
	if address, err := netip.ParseAddr(value); err == nil {
		address = address.Unmap()
		if !address.Is4() || address.IsUnspecified() || address.IsMulticast() {
			return spec.Endpoint{}, errors.New("当前仅支持具体的 IPv4 目标地址")
		}
		return spec.Endpoint{Address: address, Port: input.Port}, nil
	}
	hostname, err := spec.NormalizeHostname(value)
	if err != nil {
		return spec.Endpoint{}, errors.New("目标地址必须是有效的 IPv4 地址或域名")
	}
	resolveContext, cancel := context.WithTimeout(ctx, s.config.TargetResolveTimeout)
	defer cancel()
	address, err := s.config.ResolveTargetIPv4(resolveContext, hostname)
	if err != nil {
		return spec.Endpoint{}, fmt.Errorf("域名 %s 当前无法解析到 IPv4 地址", hostname)
	}
	address = address.Unmap()
	if !address.IsValid() || !address.Is4() || address.IsUnspecified() || address.IsMulticast() {
		return spec.Endpoint{}, fmt.Errorf("域名 %s 没有可用的 IPv4 地址", hostname)
	}
	return spec.Endpoint{Address: address, Hostname: hostname, Port: input.Port}, nil
}

func forwardTargetPayload(endpoint spec.Endpoint) forwardEndpointPayload {
	address := endpoint.Address.String()
	if endpoint.Hostname != "" {
		address = endpoint.Hostname
	}
	return forwardEndpointPayload{Address: address, Port: endpoint.Port}
}

type forwardRuntimeViewContext struct {
	nodes               map[string]store.NodeSummary
	placements          map[string]cluster.Placement
	lines               map[string]store.TunnelTemplate
	planMutationBlocked bool
	now                 time.Time
}

func (s *Server) forwardRuntimeContext(ctx context.Context) (forwardRuntimeViewContext, error) {
	runtime := newForwardRuntimeViewContext(s.config.Now().UTC())
	nodes, err := s.listAllNodes(ctx)
	if err != nil {
		return forwardRuntimeViewContext{}, fmt.Errorf("list nodes: %w", err)
	}
	for _, node := range nodes {
		runtime.nodes[node.ID] = node
	}
	status, err := s.repository.ClusterStatus(ctx, s.config.PlanID)
	if err != nil {
		return forwardRuntimeViewContext{}, fmt.Errorf("read cluster placements: %w", err)
	}
	for _, placement := range status.Placements {
		runtime.placements[placement.ForwardID] = placement
	}
	runtime.planMutationBlocked = rolloutBlocksPlanMutation(status.LatestRollout)
	lines, err := s.repository.ListTunnelTemplates(ctx, "")
	if err != nil {
		return forwardRuntimeViewContext{}, fmt.Errorf("list lines: %w", err)
	}
	for _, line := range lines {
		runtime.lines[line.ID] = line
	}
	return runtime, nil
}

func newForwardRuntimeViewContext(now time.Time) forwardRuntimeViewContext {
	return forwardRuntimeViewContext{
		nodes: make(map[string]store.NodeSummary), placements: make(map[string]cluster.Placement),
		lines: make(map[string]store.TunnelTemplate), now: now,
	}
}

func (s *Server) decorateForwardMutationView(request *http.Request, view forwardView) forwardView {
	runtime, err := s.forwardRuntimeContext(request.Context())
	if err != nil {
		// The plan mutation has already committed. Returning a generic 500 would
		// invite clients to repeat a non-idempotent create/update, while silently
		// using empty maps would falsely report in_sync. Preserve the successful
		// mutation, mark the projection unavailable, and still run role redaction.
		s.logger.Error("read forward runtime state after committed mutation", "forward_id", view.ID, "error", err)
		view.markProjectionUnavailable()
		runtime = newForwardRuntimeViewContext(s.config.Now().UTC())
	}
	return s.decorateForwardView(request, view, runtime)
}

func (s *Server) decorateForwardView(request *http.Request, view forwardView, runtime forwardRuntimeViewContext) forwardView {
	desiredIngressNodeID, desiredExitNodeID := view.IngressNodeID, view.ExitNodeID
	if placement, exists := runtime.placements[view.ID]; exists {
		view.PathMode = placement.PathMode
		view.IngressNodeID = placement.IngressID
		view.IngressNodeName = placement.IngressID
		view.ExitNodeID = placement.ExitID
		view.ExitNodeName = placement.ExitID
	} else {
		view.SyncStatus = syncError
		view.OperationStatus = operationFailed
		view.block("placement_unavailable")
	}
	ingressNodeID, exitNodeID := view.IngressNodeID, view.ExitNodeID
	if template, exists := runtime.lines[view.LineID]; exists {
		view.LineName = template.Name
		view.AccessEndpoint = forwardEndpointPayload{Address: template.AccessHost}
		if view.Listen != nil {
			view.AccessEndpoint.Port = view.Listen.Port
		}
	} else {
		view.LineName = "线路已不可用"
		view.SyncStatus = syncError
		view.OperationStatus = operationFailed
		view.block("line_unavailable")
	}
	required := appendUniqueStateValues(nil, ingressNodeID, exitNodeID, desiredIngressNodeID, desiredExitNodeID)
	allOnline := len(required) != 0
	missingNode := false
	nodeSyncing := false
	for _, nodeID := range required {
		node, exists := runtime.nodes[nodeID]
		if !exists {
			missingNode = true
			allOnline = false
			continue
		}
		if !s.nodeOnline(node, runtime.now) {
			allOnline = false
		}
		if node.DesiredGeneration != node.AppliedGeneration {
			nodeSyncing = true
		}
	}
	if len(required) != 0 {
		if allOnline {
			view.NodeStatus = "online"
		} else {
			view.NodeStatus = "offline"
		}
	}
	if missingNode {
		view.SyncStatus = syncError
		view.OperationStatus = operationFailed
		view.block("required_node_unavailable")
	} else if nodeSyncing && view.SyncStatus != syncError {
		view.SyncStatus = syncSyncing
		view.OperationStatus = operationSyncing
	}
	if view.Lifecycle == spec.LifecycleDraining {
		view.OperationStatus = operationDraining
		view.block("forward_deleting")
	}
	if runtime.planMutationBlocked {
		view.disallow("edit", "edit_port", "pause", "resume", "delete")
		view.allow("force_delete")
		view.block("config_syncing")
	}
	if session := sessionFromContext(request.Context()); session.Account.Role == iam.RoleTenant {
		// A tenant gets the public endpoint and operational state, never the
		// node-local bind address or placement topology.
		view.IngressNodeID = ""
		view.IngressNodeName = ""
		view.ExitNodeID = ""
		view.ExitNodeName = ""
		view.PathMode = ""
		view.Listen = nil
		view.BindEndpoint = nil
		view.PlanRevision = 0
	}
	if view.TenantID == ownerTenantID {
		view.TenantName = "Owner"
		return view
	}
	view.TenantName = view.TenantID
	if tenant, err := s.repository.TenantByID(request.Context(), view.TenantID); err == nil {
		view.TenantName = tenant.Name
	}
	return view
}

func (s *Server) resolveTunnelForwardInput(ctx context.Context, session iam.Session, tenantID string, plan cluster.Plan, input forwardInput) (forwardInput, error) {
	if session.Account.Role == iam.RoleTenant && input.Listen.Port != 0 {
		return forwardInput{}, errTenantManualListenPort
	}
	lineID := strings.TrimSpace(input.LineID)
	if err := spec.ValidateIdentifier("line_id", lineID); err != nil {
		return forwardInput{}, err
	}
	template, err := s.repository.TunnelTemplateByID(ctx, lineID)
	if err != nil {
		return forwardInput{}, err
	}
	if !template.Enabled {
		return forwardInput{}, fmt.Errorf("%w: 这条线路暂不允许创建新转发，请选择其他线路", iam.ErrForbidden)
	}
	if tenantID != ownerTenantID && !template.AllowsTenant(tenantID) {
		return forwardInput{}, fmt.Errorf("%w: 这条线路未分配给当前租户，请选择其他线路", iam.ErrForbidden)
	}
	if err := s.validateTunnelTemplatePlan(ctx, plan, template, true); err != nil {
		return forwardInput{}, err
	}
	port := input.Listen.Port
	if input.AutoPort || port == 0 {
		allocated, err := s.allocateTunnelPortAvailable(ctx, plan, template)
		if err != nil {
			if errors.Is(err, errLinePortPoolExhausted) {
				message := "该线路端口池已耗尽，请扩大端口范围"
				if session.Account.Role == iam.RoleTenant {
					message = "当前线路没有可用端口，请联系管理员"
				}
				return forwardInput{}, fmt.Errorf("%w: %s", errLinePortPoolExhausted, message)
			}
			return forwardInput{}, err
		}
		port = allocated
	} else {
		if port < template.PortStart || port > template.PortEnd {
			return forwardInput{}, fmt.Errorf("指定端口必须在这条线路的自动端口范围 %d-%d 内", template.PortStart, template.PortEnd)
		}
		if tunnelPortInUse(plan, template.ListenAddress, port) {
			return forwardInput{}, fmt.Errorf("端口 %d 已被占用，请更换端口或自动分配", port)
		}
		reserved, err := s.repository.ForwardPortReserved(ctx, template.ListenAddress.String(), port, "")
		if err != nil {
			return forwardInput{}, err
		}
		if reserved {
			return forwardInput{}, fmt.Errorf("端口 %d 正在等待旧转发清理完成，暂时不能复用", port)
		}
	}
	input.LineID = template.ID
	input.AutoPort = false
	input.PathMode = template.PathMode
	input.IngressNodeID = template.IngressNodeID
	input.ExitNodeID = template.ExitNodeID
	input.Listen = spec.Endpoint{Address: template.ListenAddress, Port: port}
	return input, nil
}

func lockedLineForwardInput(existing cluster.Forward, input forwardInput) forwardInput {
	input.LineID = existing.TunnelID
	input.AutoPort = false
	input.PathMode = existing.PathMode
	input.IngressNodeID = ""
	if len(existing.Ingress.NodeIDs) == 1 {
		input.IngressNodeID = existing.Ingress.NodeIDs[0]
	}
	input.ExitNodeID = ""
	if existing.Exit != nil && len(existing.Exit.NodeIDs) == 1 {
		input.ExitNodeID = existing.Exit.NodeIDs[0]
	}
	input.Listen = existing.Listen
	return input
}

func (s *Server) resolveExistingForwardPort(ctx context.Context, session iam.Session, plan cluster.Plan, existing cluster.Forward, requested uint16, automatic bool) (uint16, error) {
	template, err := s.repository.TunnelTemplateByID(ctx, existing.TunnelID)
	if err != nil {
		return 0, err
	}
	if session.Account.Role == iam.RoleTenant && !template.AllowsTenant(session.Account.TenantID) {
		return 0, iam.ErrForbidden
	}
	if automatic {
		for port := uint32(template.PortStart); port <= uint32(template.PortEnd); port++ {
			candidate := uint16(port)
			if candidate == existing.Listen.Port || tunnelPortInUseExcept(plan, template.ListenAddress, candidate, existing.ID) {
				continue
			}
			reserved, err := s.repository.ForwardPortReserved(ctx, template.ListenAddress.String(), candidate, existing.ID)
			if err != nil {
				return 0, err
			}
			if !reserved {
				return candidate, nil
			}
		}
		return 0, errLinePortPoolExhausted
	}
	if requested < template.PortStart || requested > template.PortEnd {
		return 0, fmt.Errorf("指定端口必须在线路端口范围 %d-%d 内", template.PortStart, template.PortEnd)
	}
	if requested == existing.Listen.Port {
		return requested, nil
	}
	if tunnelPortInUseExcept(plan, template.ListenAddress, requested, existing.ID) {
		return 0, fmt.Errorf("端口 %d 已被占用，请更换端口或自动分配", requested)
	}
	reserved, err := s.repository.ForwardPortReserved(ctx, template.ListenAddress.String(), requested, existing.ID)
	if err != nil {
		return 0, err
	}
	if reserved {
		return 0, fmt.Errorf("端口 %d 正在等待旧转发清理完成，暂时不能复用", requested)
	}
	return requested, nil
}

// A UDP socket bound to all local addresses can choose the Fabric address as
// its reply source when the relay target is the exit node itself. That reply no
// longer matches the ingress NAT tuple and is silently dropped. Reject the
// configuration up front; ordinary remote targets and TCP-only local services
// are unaffected.
func relayUDPTargetIsExitListenIP(plan cluster.Plan, forward cluster.Forward, target spec.Endpoint) bool {
	if forward.PathMode != spec.PathViaExit || forward.Exit == nil || len(forward.Exit.NodeIDs) != 1 {
		return false
	}
	hasUDP := false
	for _, protocol := range forward.Protocols {
		if protocol == spec.ProtocolUDP {
			hasUDP = true
			break
		}
	}
	if !hasUDP {
		return false
	}
	exitNodeID := forward.Exit.NodeIDs[0]
	for _, node := range plan.Nodes {
		if node.ID != exitNodeID {
			continue
		}
		for _, listenIP := range node.ListenIPs {
			if listenIP.Unmap() == target.Address.Unmap() {
				return true
			}
		}
		return false
	}
	return false
}

func bareLifecycleInput(input forwardInput) bool {
	return strings.TrimSpace(input.TenantID) == "" && strings.TrimSpace(input.LineID) == "" && !input.AutoPort && len(input.Protocols) == 0 &&
		!input.Listen.Address.IsValid() && input.Listen.Port == 0 && strings.TrimSpace(input.Target.Address) == "" && input.Target.Port == 0 &&
		input.PathMode == "" && strings.TrimSpace(input.IngressNodeID) == "" && strings.TrimSpace(input.ExitNodeID) == "" &&
		input.RateLimit == nil && input.TrafficQuota == nil && input.ExpiresAt == nil
}

func barePortUpdateInput(input forwardInput) bool {
	return strings.TrimSpace(input.TenantID) == "" && len(input.Protocols) == 0 &&
		!input.Listen.Address.IsValid() && strings.TrimSpace(input.Target.Address) == "" && input.Target.Port == 0 &&
		input.PathMode == "" && strings.TrimSpace(input.IngressNodeID) == "" && strings.TrimSpace(input.ExitNodeID) == "" &&
		input.RateLimit == nil && input.TrafficQuota == nil && input.ExpiresAt == nil && input.Enabled == nil
}

func (s *Server) allocateTunnelPortAvailable(ctx context.Context, plan cluster.Plan, template store.TunnelTemplate) (uint16, error) {
	for port := uint32(template.PortStart); port <= uint32(template.PortEnd); port++ {
		candidate := uint16(port)
		if tunnelPortInUse(plan, template.ListenAddress, candidate) {
			continue
		}
		reserved, err := s.repository.ForwardPortReserved(ctx, template.ListenAddress.String(), candidate, "")
		if err != nil {
			return 0, err
		}
		if !reserved {
			return candidate, nil
		}
	}
	return 0, errLinePortPoolExhausted
}

// Auto-assigned ports are exclusive across TCP and UDP.  nftables could use
// the same number for different protocols, but one address per forward is
// substantially easier for tenants to reason about and avoids future clashes.
func tunnelPortInUse(plan cluster.Plan, address netip.Addr, port uint16) bool {
	return tunnelPortInUseExcept(plan, address, port, "")
}

func tunnelPortInUseExcept(plan cluster.Plan, address netip.Addr, port uint16, exceptForwardID string) bool {
	for _, forward := range plan.Forwards {
		if (exceptForwardID == "" || forward.ID != exceptForwardID) && forward.Listen.Port == port && forward.Listen.Address.Unmap() == address.Unmap() {
			return true
		}
	}
	return false
}

func planWithoutForward(source cluster.Plan, index int) cluster.Plan {
	plan := source.Canonical()
	if index < 0 || index >= len(plan.Forwards) {
		return plan
	}
	poolID := plan.Forwards[index].BackendPoolID
	forwardID := plan.Forwards[index].ID
	keptForwards := make([]cluster.Forward, 0, len(plan.Forwards)-1)
	for _, forward := range plan.Forwards {
		if forward.ID != forwardID {
			keptForwards = append(keptForwards, forward)
		}
	}
	plan.Forwards = keptForwards
	poolUsed := false
	for _, forward := range plan.Forwards {
		poolUsed = poolUsed || forward.BackendPoolID == poolID
	}
	if !poolUsed {
		keptPools := make([]cluster.BackendPool, 0, len(plan.BackendPools)-1)
		for _, pool := range plan.BackendPools {
			if pool.ID != poolID {
				keptPools = append(keptPools, pool)
			}
		}
		plan.BackendPools = keptPools
	}
	return plan
}

func editablePool(plan cluster.Plan, poolID string) (int, bool) {
	managedName := strings.HasPrefix(poolID, "pool_fwd_")
	poolIndex := -1
	for index := range plan.BackendPools {
		if plan.BackendPools[index].ID == poolID {
			poolIndex = index
			break
		}
	}
	if poolIndex < 0 || !managedName || len(plan.BackendPools[poolIndex].Backends) != 1 || plan.BackendPools[poolIndex].Backends[0].ID != "primary" {
		return poolIndex, false
	}
	references := 0
	for _, forward := range plan.Forwards {
		if forward.BackendPoolID == poolID {
			references++
		}
	}
	return poolIndex, references == 1
}

func forwardIndex(plan cluster.Plan, forwardID string) int {
	for index := range plan.Forwards {
		if plan.Forwards[index].ID == forwardID {
			return index
		}
	}
	return -1
}

func tenantForwardCount(plan cluster.Plan, tenantID string) uint32 {
	var count uint32
	for _, forward := range plan.Forwards {
		if forward.UserID == tenantID && forward.Lifecycle != spec.LifecycleForceDeleting {
			count++
		}
	}
	return count
}

func validateManagementListenIP(plan cluster.Plan, forward cluster.Forward) error {
	if len(forward.Ingress.NodeIDs) != 1 {
		return errors.New("management forward ingress node is invalid")
	}
	nodeID := forward.Ingress.NodeIDs[0]
	for _, node := range plan.Nodes {
		if node.ID != nodeID {
			continue
		}
		for _, address := range node.ListenIPs {
			if address.Unmap() == forward.Listen.Address.Unmap() {
				return nil
			}
		}
		return fmt.Errorf("listen address %s is not configured in ingress node %s listen_ips", forward.Listen.Address, nodeID)
	}
	return fmt.Errorf("ingress node %s is invalid", nodeID)
}

func (s *Server) syncManagedUserPolicy(request *http.Request, plan *cluster.Plan, tenantID string) error {
	if tenantID == ownerTenantID {
		return nil
	}
	policy, err := s.repository.TenantPolicy(request.Context(), tenantID)
	if err != nil {
		return err
	}
	expected, err := policy.DataPlanePolicy()
	if err != nil {
		return err
	}
	plan.UserPolicies = replaceUserPolicy(plan.UserPolicies, tenantID, expected)
	return nil
}

func replaceUserPolicy(policies []spec.UserPolicySpec, userID string, expected *spec.UserPolicySpec) []spec.UserPolicySpec {
	result := make([]spec.UserPolicySpec, 0, len(policies)+1)
	for _, policy := range policies {
		if policy.UserID != userID {
			result = append(result, policy)
		}
	}
	if expected != nil {
		result = append(result, *expected)
	}
	return result
}
