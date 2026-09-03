package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/netip"
	"sort"
	"strings"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/spec"
)

// TunnelTemplate is the internal representation of an Owner-managed reusable
// line. Created forwards still carry the resolved node assignments in their
// immutable Cluster Plan revision.
type TunnelTemplate struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	PathMode        spec.PathMode `json:"-"`
	IngressNodeID   string        `json:"ingress_node_id"`
	ExitNodeID      string        `json:"exit_node_id"`
	ListenAddress   netip.Addr    `json:"listen_address"`
	AccessHost      string        `json:"access_host"`
	PortStart       uint16        `json:"port_start"`
	PortEnd         uint16        `json:"port_end"`
	Enabled         bool          `json:"enabled"`
	TenantIDs       []string      `json:"tenant_ids"`
	ResourceVersion uint64        `json:"resource_version"`
	CreatedAt       time.Time     `json:"created_at"`
	UpdatedAt       time.Time     `json:"updated_at"`
}

func (t TunnelTemplate) AllowsTenant(tenantID string) bool {
	for _, candidate := range t.TenantIDs {
		if candidate == tenantID {
			return true
		}
	}
	return false
}

func (t TunnelTemplate) Canonical() (TunnelTemplate, error) {
	t.ID = strings.TrimSpace(t.ID)
	if err := spec.ValidateIdentifier("line_id", t.ID); err != nil {
		return TunnelTemplate{}, errors.New("线路编号无效")
	}
	t.Name = strings.TrimSpace(t.Name)
	if len(t.Name) == 0 || len(t.Name) > 128 || strings.ContainsAny(t.Name, "\r\n\x00") {
		return TunnelTemplate{}, errors.New("线路名称需为 1–128 个字符，且不能换行")
	}
	t.IngressNodeID = strings.TrimSpace(t.IngressNodeID)
	t.ExitNodeID = strings.TrimSpace(t.ExitNodeID)
	if err := spec.ValidateIdentifier("ingress_node_id", t.IngressNodeID); err != nil {
		return TunnelTemplate{}, err
	}
	switch t.PathMode {
	case spec.PathDirect:
		t.ExitNodeID = ""
	case spec.PathViaExit:
		if err := spec.ValidateIdentifier("exit_node_id", t.ExitNodeID); err != nil {
			return TunnelTemplate{}, err
		}
		if t.IngressNodeID == t.ExitNodeID {
			return TunnelTemplate{}, errors.New("线路的入口节点和出口节点不能相同")
		}
	default:
		return TunnelTemplate{}, errors.New("线路类型无效")
	}
	t.ListenAddress = t.ListenAddress.Unmap()
	if !t.ListenAddress.IsValid() || !t.ListenAddress.Is4() || t.ListenAddress.IsUnspecified() || t.ListenAddress.IsMulticast() {
		return TunnelTemplate{}, errors.New("入口 IP 无效")
	}
	/*
	 * 客户端访问地址只用于展示和审计名（转发列表里那一列、install 命令里的提示），
	 * 它不参与任何绑定——真正监听哪里由 ListenAddress 决定。
	 * 所以这里可以收下几个"通配"写法：部署在 NAT 或多入口后面时，
	 * 运维想告诉租户的就是"你连哪个地址都行"，而不是某一个具体 IP。
	 */
	t.AccessHost = strings.TrimSpace(t.AccessHost)
	switch t.AccessHost {
	case "":
		t.AccessHost = t.ListenAddress.String()
	case "*", "0.0.0.0", "::":
		// 原样保留，不做归一化：这三个写法各自有各自的含义，改写会让人以为填错了
	default:
		if address, err := netip.ParseAddr(t.AccessHost); err == nil {
			address = address.Unmap()
			if address.IsMulticast() {
				return TunnelTemplate{}, errors.New("客户端访问地址必须是有效的 IP 地址或域名")
			}
			t.AccessHost = address.String()
		} else if hostname, err := spec.NormalizeHostname(t.AccessHost); err != nil {
			return TunnelTemplate{}, errors.New("客户端访问地址必须是有效的 IP 地址或域名")
		} else {
			t.AccessHost = hostname
		}
	}
	if t.PortStart == 0 || t.PortEnd == 0 || t.PortStart > t.PortEnd {
		return TunnelTemplate{}, errors.New("自动端口范围无效")
	}
	seen := make(map[string]struct{}, len(t.TenantIDs))
	tenantIDs := make([]string, 0, len(t.TenantIDs))
	for index, tenantID := range t.TenantIDs {
		tenantID = strings.TrimSpace(tenantID)
		if err := spec.ValidateIdentifier(fmt.Sprintf("tenant_ids[%d]", index), tenantID); err != nil {
			return TunnelTemplate{}, err
		}
		if tenantID == "owner" {
			return TunnelTemplate{}, errors.New("管理员不能作为线路租户")
		}
		if _, exists := seen[tenantID]; exists {
			continue
		}
		seen[tenantID] = struct{}{}
		tenantIDs = append(tenantIDs, tenantID)
	}
	sort.Strings(tenantIDs)
	t.TenantIDs = tenantIDs
	return t, nil
}

// CreateTunnelTemplate creates an unbound route template.  The management
// layer validates that the nodes and address belong to the active plan before
// calling this method.
func (s *Store) CreateTunnelTemplate(ctx context.Context, template TunnelTemplate) (TunnelTemplate, error) {
	canonical, err := template.Canonical()
	if err != nil {
		return TunnelTemplate{}, err
	}
	if canonical.PathMode == spec.PathDirect {
		return s.createDirectLineTemplate(ctx, canonical)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("begin tunnel template create: %w", err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
INSERT INTO tunnel_templates(id,name,ingress_node_id,exit_node_id,listen_address,access_host,port_start,port_end,enabled,resource_version)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`,
		canonical.ID, canonical.Name, canonical.IngressNodeID, canonical.ExitNodeID, canonical.ListenAddress.String(), canonical.AccessHost,
		int64(canonical.PortStart), int64(canonical.PortEnd), canonical.Enabled); err != nil {
		return TunnelTemplate{}, fmt.Errorf("insert tunnel template: %w", err)
	}
	for _, tenantID := range canonical.TenantIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO tunnel_template_tenants(tunnel_id,tenant_id) VALUES ($1,$2)`, canonical.ID, tenantID); err != nil {
			return TunnelTemplate{}, fmt.Errorf("assign tunnel template tenant: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return TunnelTemplate{}, fmt.Errorf("commit tunnel template create: %w", err)
	}
	return s.TunnelTemplateByID(ctx, canonical.ID)
}

func (s *Store) TunnelTemplateByID(ctx context.Context, tunnelID string) (TunnelTemplate, error) {
	if err := spec.ValidateIdentifier("tunnel_id", tunnelID); err != nil {
		return TunnelTemplate{}, err
	}
	template, err := scanTunnelTemplate(s.pool.QueryRow(ctx, `
SELECT id,name,ingress_node_id,exit_node_id,listen_address,access_host,port_start,port_end,enabled,resource_version,created_at,updated_at
FROM tunnel_templates WHERE id=$1`, tunnelID))
	if errors.Is(err, sql.ErrNoRows) {
		return s.directLineTemplateByID(ctx, tunnelID)
	}
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("read tunnel template: %w", err)
	}
	tenantIDs, err := loadTunnelTemplateTenants(ctx, s.pool, template.ID)
	if err != nil {
		return TunnelTemplate{}, err
	}
	template.TenantIDs = tenantIDs
	return template, nil
}

// ListTunnelTemplates returns every template to Owner callers (tenantID is
// empty), or only enabled templates explicitly assigned to a tenant.
func (s *Store) ListTunnelTemplates(ctx context.Context, tenantID string) ([]TunnelTemplate, error) {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID != "" && tenantID != "owner" {
		if err := spec.ValidateIdentifier("tenant_id", tenantID); err != nil {
			return nil, err
		}
	}
	query := `
SELECT t.id,t.name,t.ingress_node_id,t.exit_node_id,t.listen_address,t.access_host,t.port_start,t.port_end,t.enabled,t.resource_version,t.created_at,t.updated_at
FROM tunnel_templates t`
	args := []any{}
	if tenantID != "" && tenantID != "owner" {
		query += ` WHERE t.enabled=1 AND EXISTS (
SELECT 1 FROM tunnel_template_tenants a WHERE a.tunnel_id=t.id AND a.tenant_id=$1)`
		args = append(args, tenantID)
	}
	query += ` ORDER BY t.name COLLATE NOCASE,t.id`
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list tunnel templates: %w", err)
	}
	result := make([]TunnelTemplate, 0)
	for rows.Next() {
		template, err := scanTunnelTemplate(rows)
		if err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan tunnel template: %w", err)
		}
		result = append(result, template)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("iterate tunnel templates: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close tunnel template list: %w", err)
	}
	for index := range result {
		tenantIDs, err := loadTunnelTemplateTenants(ctx, s.pool, result[index].ID)
		if err != nil {
			return nil, err
		}
		result[index].TenantIDs = tenantIDs
	}
	direct, err := s.listDirectLineTemplates(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	result = append(result, direct...)
	sort.Slice(result, func(first, second int) bool {
		firstName := strings.ToLower(result[first].Name)
		secondName := strings.ToLower(result[second].Name)
		if firstName == secondName {
			return result[first].ID < result[second].ID
		}
		return firstName < secondName
	})
	return result, nil
}

func (s *Store) UpdateTunnelTemplate(ctx context.Context, template TunnelTemplate) (TunnelTemplate, error) {
	if template.ResourceVersion == 0 {
		return TunnelTemplate{}, errors.New("保存线路需要版本号，请刷新页面后重试")
	}
	canonical, err := template.Canonical()
	if err != nil {
		return TunnelTemplate{}, err
	}
	current, err := s.TunnelTemplateByID(ctx, canonical.ID)
	if err != nil {
		return TunnelTemplate{}, err
	}
	if current.PathMode != canonical.PathMode {
		return TunnelTemplate{}, errors.New("线路类型不能在编辑时改变")
	}
	if canonical.PathMode == spec.PathDirect {
		return s.updateDirectLineTemplate(ctx, canonical)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("begin tunnel template update: %w", err)
	}
	defer tx.Rollback(ctx)
	result, err := tx.Exec(ctx, `
UPDATE tunnel_templates SET name=$2,ingress_node_id=$3,exit_node_id=$4,listen_address=$5,access_host=$6,port_start=$7,port_end=$8,
enabled=$9,resource_version=resource_version+1,updated_at=now()
WHERE id=$1 AND resource_version=$10`,
		canonical.ID, canonical.Name, canonical.IngressNodeID, canonical.ExitNodeID, canonical.ListenAddress.String(), canonical.AccessHost,
		int64(canonical.PortStart), int64(canonical.PortEnd), canonical.Enabled, int64(canonical.ResourceVersion))
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("update tunnel template: %w", err)
	}
	if result.RowsAffected() != 1 {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM tunnel_templates WHERE id=$1)`, canonical.ID).Scan(&exists); err != nil {
			return TunnelTemplate{}, fmt.Errorf("read tunnel template update state: %w", err)
		}
		if !exists {
			return TunnelTemplate{}, iam.ErrNotFound
		}
		return TunnelTemplate{}, iam.ErrConflict
	}
	if _, err := tx.Exec(ctx, `DELETE FROM tunnel_template_tenants WHERE tunnel_id=$1`, canonical.ID); err != nil {
		return TunnelTemplate{}, fmt.Errorf("clear tunnel template tenants: %w", err)
	}
	for _, tenantID := range canonical.TenantIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO tunnel_template_tenants(tunnel_id,tenant_id) VALUES ($1,$2)`, canonical.ID, tenantID); err != nil {
			return TunnelTemplate{}, fmt.Errorf("replace tunnel template tenant: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return TunnelTemplate{}, fmt.Errorf("commit tunnel template update: %w", err)
	}
	return s.TunnelTemplateByID(ctx, canonical.ID)
}

func (s *Store) DeleteTunnelTemplate(ctx context.Context, tunnelID string, resourceVersion uint64) error {
	if err := spec.ValidateIdentifier("line_id", tunnelID); err != nil {
		return errors.New("线路编号无效")
	}
	if resourceVersion == 0 {
		return errors.New("缺少版本号，请刷新页面后重试")
	}
	current, err := s.TunnelTemplateByID(ctx, tunnelID)
	if err != nil {
		return err
	}
	if current.PathMode == spec.PathDirect {
		return s.deleteDirectLineTemplate(ctx, tunnelID, resourceVersion)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin tunnel template delete: %w", err)
	}
	defer tx.Rollback(ctx)
	result, err := tx.Exec(ctx, `DELETE FROM tunnel_templates WHERE id=$1 AND resource_version=$2`, tunnelID, int64(resourceVersion))
	if err != nil {
		return fmt.Errorf("delete tunnel template: %w", err)
	}
	if result.RowsAffected() != 1 {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM tunnel_templates WHERE id=$1)`, tunnelID).Scan(&exists); err != nil {
			return fmt.Errorf("read tunnel template delete state: %w", err)
		}
		if !exists {
			return iam.ErrNotFound
		}
		return iam.ErrConflict
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit tunnel template delete: %w", err)
	}
	return nil
}

func scanTunnelTemplate(scanner interface{ Scan(...any) error }) (TunnelTemplate, error) {
	var template TunnelTemplate
	var listenAddress string
	var portStart, portEnd, resourceVersion int64
	var enabled bool
	if err := scanner.Scan(&template.ID, &template.Name, &template.IngressNodeID, &template.ExitNodeID, &listenAddress, &template.AccessHost,
		&portStart, &portEnd, &enabled, &resourceVersion, &template.CreatedAt, &template.UpdatedAt); err != nil {
		return TunnelTemplate{}, err
	}
	address, err := netip.ParseAddr(listenAddress)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("parse stored tunnel listen address: %w", err)
	}
	template.ListenAddress = address.Unmap()
	template.PathMode = spec.PathViaExit
	template.PortStart = uint16(portStart)
	template.PortEnd = uint16(portEnd)
	template.Enabled = enabled
	template.ResourceVersion = uint64(resourceVersion)
	template.CreatedAt = template.CreatedAt.UTC()
	template.UpdatedAt = template.UpdatedAt.UTC()
	return template, nil
}

func loadTunnelTemplateTenants(ctx context.Context, q queryer, tunnelID string) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT tenant_id FROM tunnel_template_tenants WHERE tunnel_id=$1 ORDER BY tenant_id`, tunnelID)
	if err != nil {
		return nil, fmt.Errorf("list tunnel template tenants: %w", err)
	}
	defer rows.Close()
	result := make([]string, 0)
	for rows.Next() {
		var tenantID string
		if err := rows.Scan(&tenantID); err != nil {
			return nil, fmt.Errorf("scan tunnel template tenant: %w", err)
		}
		result = append(result, tenantID)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate tunnel template tenants: %w", err)
	}
	return result, nil
}

// Direct lines intentionally use a separate table. SQLite cannot add the
// required nullable exit-node shape to the already-released relay table
// without rebuilding it, and existing relay lines must stay untouched.
func (s *Store) createDirectLineTemplate(ctx context.Context, template TunnelTemplate) (TunnelTemplate, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("begin direct line create: %w", err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
INSERT INTO direct_line_templates(id,name,ingress_node_id,listen_address,access_host,port_start,port_end,enabled,resource_version)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1)`,
		template.ID, template.Name, template.IngressNodeID, template.ListenAddress.String(), template.AccessHost, int64(template.PortStart), int64(template.PortEnd), template.Enabled); err != nil {
		return TunnelTemplate{}, fmt.Errorf("insert direct line: %w", err)
	}
	for _, tenantID := range template.TenantIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO direct_line_template_tenants(line_id,tenant_id) VALUES ($1,$2)`, template.ID, tenantID); err != nil {
			return TunnelTemplate{}, fmt.Errorf("assign direct line tenant: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return TunnelTemplate{}, fmt.Errorf("commit direct line create: %w", err)
	}
	return s.directLineTemplateByID(ctx, template.ID)
}

func (s *Store) directLineTemplateByID(ctx context.Context, lineID string) (TunnelTemplate, error) {
	template, err := scanDirectLineTemplate(s.pool.QueryRow(ctx, `
SELECT id,name,ingress_node_id,listen_address,access_host,port_start,port_end,enabled,resource_version,created_at,updated_at
FROM direct_line_templates WHERE id=$1`, lineID))
	if errors.Is(err, sql.ErrNoRows) {
		return TunnelTemplate{}, iam.ErrNotFound
	}
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("read direct line: %w", err)
	}
	tenantIDs, err := loadDirectLineTemplateTenants(ctx, s.pool, template.ID)
	if err != nil {
		return TunnelTemplate{}, err
	}
	template.TenantIDs = tenantIDs
	return template, nil
}

func (s *Store) listDirectLineTemplates(ctx context.Context, tenantID string) ([]TunnelTemplate, error) {
	query := `
SELECT l.id,l.name,l.ingress_node_id,l.listen_address,l.access_host,l.port_start,l.port_end,l.enabled,l.resource_version,l.created_at,l.updated_at
FROM direct_line_templates l`
	args := []any{}
	if tenantID != "" && tenantID != "owner" {
		query += ` WHERE l.enabled=1 AND EXISTS (
SELECT 1 FROM direct_line_template_tenants a WHERE a.line_id=l.id AND a.tenant_id=$1)`
		args = append(args, tenantID)
	}
	query += ` ORDER BY l.name COLLATE NOCASE,l.id`
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list direct lines: %w", err)
	}
	defer rows.Close()
	result := make([]TunnelTemplate, 0)
	for rows.Next() {
		template, err := scanDirectLineTemplate(rows)
		if err != nil {
			return nil, fmt.Errorf("scan direct line: %w", err)
		}
		result = append(result, template)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate direct lines: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close direct line list: %w", err)
	}
	for index := range result {
		tenantIDs, err := loadDirectLineTemplateTenants(ctx, s.pool, result[index].ID)
		if err != nil {
			return nil, err
		}
		result[index].TenantIDs = tenantIDs
	}
	return result, nil
}

func (s *Store) updateDirectLineTemplate(ctx context.Context, template TunnelTemplate) (TunnelTemplate, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("begin direct line update: %w", err)
	}
	defer tx.Rollback(ctx)
	result, err := tx.Exec(ctx, `
UPDATE direct_line_templates SET name=$2,ingress_node_id=$3,listen_address=$4,access_host=$5,port_start=$6,port_end=$7,
enabled=$8,resource_version=resource_version+1,updated_at=now()
WHERE id=$1 AND resource_version=$9`, template.ID, template.Name, template.IngressNodeID, template.ListenAddress.String(), template.AccessHost,
		int64(template.PortStart), int64(template.PortEnd), template.Enabled, int64(template.ResourceVersion))
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("update direct line: %w", err)
	}
	if result.RowsAffected() != 1 {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM direct_line_templates WHERE id=$1)`, template.ID).Scan(&exists); err != nil {
			return TunnelTemplate{}, fmt.Errorf("read direct line update state: %w", err)
		}
		if !exists {
			return TunnelTemplate{}, iam.ErrNotFound
		}
		return TunnelTemplate{}, iam.ErrConflict
	}
	if _, err := tx.Exec(ctx, `DELETE FROM direct_line_template_tenants WHERE line_id=$1`, template.ID); err != nil {
		return TunnelTemplate{}, fmt.Errorf("clear direct line tenants: %w", err)
	}
	for _, tenantID := range template.TenantIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO direct_line_template_tenants(line_id,tenant_id) VALUES ($1,$2)`, template.ID, tenantID); err != nil {
			return TunnelTemplate{}, fmt.Errorf("replace direct line tenant: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return TunnelTemplate{}, fmt.Errorf("commit direct line update: %w", err)
	}
	return s.directLineTemplateByID(ctx, template.ID)
}

func (s *Store) deleteDirectLineTemplate(ctx context.Context, lineID string, resourceVersion uint64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin direct line delete: %w", err)
	}
	defer tx.Rollback(ctx)
	result, err := tx.Exec(ctx, `DELETE FROM direct_line_templates WHERE id=$1 AND resource_version=$2`, lineID, int64(resourceVersion))
	if err != nil {
		return fmt.Errorf("delete direct line: %w", err)
	}
	if result.RowsAffected() != 1 {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM direct_line_templates WHERE id=$1)`, lineID).Scan(&exists); err != nil {
			return fmt.Errorf("read direct line delete state: %w", err)
		}
		if !exists {
			return iam.ErrNotFound
		}
		return iam.ErrConflict
	}
	return tx.Commit(ctx)
}

func scanDirectLineTemplate(scanner interface{ Scan(...any) error }) (TunnelTemplate, error) {
	var template TunnelTemplate
	var listenAddress string
	var portStart, portEnd, resourceVersion int64
	var enabled bool
	if err := scanner.Scan(&template.ID, &template.Name, &template.IngressNodeID, &listenAddress, &template.AccessHost, &portStart, &portEnd,
		&enabled, &resourceVersion, &template.CreatedAt, &template.UpdatedAt); err != nil {
		return TunnelTemplate{}, err
	}
	address, err := netip.ParseAddr(listenAddress)
	if err != nil {
		return TunnelTemplate{}, fmt.Errorf("parse stored direct line listen address: %w", err)
	}
	template.PathMode = spec.PathDirect
	template.ListenAddress = address.Unmap()
	template.PortStart = uint16(portStart)
	template.PortEnd = uint16(portEnd)
	template.Enabled = enabled
	template.ResourceVersion = uint64(resourceVersion)
	template.CreatedAt = template.CreatedAt.UTC()
	template.UpdatedAt = template.UpdatedAt.UTC()
	return template, nil
}

func loadDirectLineTemplateTenants(ctx context.Context, q queryer, lineID string) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT tenant_id FROM direct_line_template_tenants WHERE line_id=$1 ORDER BY tenant_id`, lineID)
	if err != nil {
		return nil, fmt.Errorf("list direct line tenants: %w", err)
	}
	defer rows.Close()
	result := make([]string, 0)
	for rows.Next() {
		var tenantID string
		if err := rows.Scan(&tenantID); err != nil {
			return nil, fmt.Errorf("scan direct line tenant: %w", err)
		}
		result = append(result, tenantID)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate direct line tenants: %w", err)
	}
	return result, nil
}
