package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"l4way.local/l4way/internal/controller/iam"
)

const (
	maxTenantPageSize = 200
	maxAuditPageSize  = 500
)

type TenantCreate struct {
	ID            string
	Name          string
	Username      string
	DisplayName   string
	PasswordHash  string
	ExpiresAt     *time.Time
	InitialPolicy *iam.Policy
}

type ManagementAuditQuery struct {
	Limit        int
	Offset       int
	Actor        string
	ActionPrefix string
	Outcome      string
	From         *time.Time
	To           *time.Time
}

type ActiveManagementSession struct {
	SourceIP   string    `json:"source_ip"`
	StartedAt  time.Time `json:"started_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	ExpiresAt  time.Time `json:"expires_at"`
}

func (s *Store) CreateOwner(ctx context.Context, username, displayName, passwordHash string) (iam.Account, error) {
	username, err := iam.NormalizeUsername(username)
	if err != nil {
		return iam.Account{}, err
	}
	displayName, err = iam.ValidateDisplayName(displayName)
	if err != nil {
		return iam.Account{}, err
	}
	if len(passwordHash) < 32 || len(passwordHash) > 512 {
		return iam.Account{}, errors.New("owner password hash is invalid")
	}
	accountID, err := iam.NewID("account")
	if err != nil {
		return iam.Account{}, err
	}
	now := time.Now().UTC()
	result, err := s.pool.Exec(ctx, `
INSERT INTO accounts(id,username,display_name,role,password_hash,status,created_at,updated_at)
VALUES ($1,$2,$3,'owner',$4,'active',$5,$5)
ON CONFLICT DO NOTHING`, accountID, username, displayName, passwordHash, now)
	if err != nil {
		return iam.Account{}, fmt.Errorf("create Owner account: %w", err)
	}
	if result.RowsAffected() != 1 {
		return iam.Account{}, fmt.Errorf("%w: an Owner or username already exists", iam.ErrConflict)
	}
	return s.AccountByID(ctx, accountID)
}

func (s *Store) OwnerCount(ctx context.Context) (int, error) {
	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM accounts WHERE role='owner'`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count Owner accounts: %w", err)
	}
	return count, nil
}

func (s *Store) CreateTenant(ctx context.Context, input TenantCreate) (iam.Tenant, iam.Account, iam.Policy, error) {
	name, err := iam.ValidateTenantName(input.Name)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	username, err := iam.NormalizeUsername(input.Username)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	displayName, err := iam.ValidateDisplayName(input.DisplayName)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	if len(input.PasswordHash) < 32 || len(input.PasswordHash) > 512 {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, errors.New("tenant password hash is invalid")
	}
	now := time.Now().UTC()
	if input.ExpiresAt != nil && !now.Before(*input.ExpiresAt) {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, errors.New("tenant expiry must be in the future")
	}
	tenantID := strings.TrimSpace(input.ID)
	if tenantID == "" {
		tenantID, err = iam.NewID("tenant")
		if err != nil {
			return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
		}
	} else if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	accountID, err := iam.NewID("account")
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("begin tenant creation: %w", err)
	}
	defer tx.Rollback(ctx)
	policy := iam.EmptyPolicy(tenantID)
	if input.InitialPolicy != nil {
		policy = *input.InitialPolicy
		policy.TenantID = tenantID
		policy.ResourceVersion = 1
		policy.CreatedAt = time.Time{}
		policy.UpdatedAt = time.Time{}
		policy = iam.CanonicalizePolicy(policy)
		if err := policy.Validate(); err != nil {
			return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
		}
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO tenants(id,name,status,expires_at,created_at,updated_at)
VALUES ($1,$2,'active',$3,$4,$4)`, tenantID, name, input.ExpiresAt, now); err != nil {
		if isUniqueViolation(err) {
			return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("%w: tenant already exists", iam.ErrConflict)
		}
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("create tenant: %w", err)
	}
	allowedProtocols, _ := json.Marshal(policy.AllowedProtocols)
	deniedTargets, _ := json.Marshal(policy.DeniedTargetCIDRs)
	if _, err := tx.Exec(ctx, `
INSERT INTO tenant_policies(
	    tenant_id,allowed_protocols,max_forwards,ingress_rate_limit_bps,egress_rate_limit_bps,
	    traffic_quota_bytes,traffic_quota_mode,allow_private_targets,denied_target_cidrs,created_at,updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
		tenantID, allowedProtocols, policy.MaxForwards, policy.IngressRateLimitBPS, policy.EgressRateLimitBPS,
		policy.TrafficQuotaBytes, policy.TrafficQuotaMode, policy.AllowPrivateTargets, deniedTargets, now); err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("create tenant policy: %w", err)
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO accounts(id,tenant_id,username,display_name,role,password_hash,status,expires_at,created_at,updated_at)
VALUES ($1,$2,$3,$4,'tenant',$5,'active',$6,$7,$7)`, accountID, tenantID, username, displayName, input.PasswordHash, input.ExpiresAt, now); err != nil {
		if isUniqueViolation(err) {
			return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("%w: username already exists", iam.ErrConflict)
		}
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("create tenant account: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, fmt.Errorf("commit tenant creation: %w", err)
	}
	tenant, err := s.TenantByID(ctx, tenantID)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	account, err := s.AccountByID(ctx, accountID)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	policy, err = s.TenantPolicy(ctx, tenantID)
	if err != nil {
		return iam.Tenant{}, iam.Account{}, iam.Policy{}, err
	}
	return tenant, account, policy, nil
}

func (s *Store) TenantByID(ctx context.Context, tenantID string) (iam.Tenant, error) {
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return iam.Tenant{}, err
	}
	return scanTenant(s.pool.QueryRow(ctx, `
SELECT id,name,status,expires_at,resource_version,created_at,updated_at FROM tenants WHERE id=$1`, tenantID))
}

func (s *Store) ListTenants(ctx context.Context, limit, offset int) ([]iam.Tenant, error) {
	if limit <= 0 || limit > maxTenantPageSize {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	rows, err := s.pool.Query(ctx, `
SELECT id,name,status,expires_at,resource_version,created_at,updated_at
FROM tenants ORDER BY created_at DESC,id LIMIT $1 OFFSET $2`, limit, offset)
	if err != nil {
		return nil, fmt.Errorf("list tenants: %w", err)
	}
	defer rows.Close()
	result := make([]iam.Tenant, 0)
	for rows.Next() {
		tenant, err := scanTenant(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, tenant)
	}
	return result, rows.Err()
}

func (s *Store) CountTenants(ctx context.Context) (int, error) {
	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM tenants`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count tenants: %w", err)
	}
	return count, nil
}

func (s *Store) CountActiveTenants(ctx context.Context, now time.Time) (int, error) {
	var count int
	err := s.pool.QueryRow(ctx, `
SELECT COUNT(*) FROM tenants
WHERE status='active' AND (expires_at IS NULL OR expires_at>$1)`, now.UTC()).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("count active tenants: %w", err)
	}
	return count, nil
}

func (s *Store) UpdateTenant(ctx context.Context, tenantID, name string, status iam.Status, expiresAt *time.Time, expectedVersion uint64) (iam.Tenant, error) {
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return iam.Tenant{}, err
	}
	name, err := iam.ValidateTenantName(name)
	if err != nil {
		return iam.Tenant{}, err
	}
	if status != iam.StatusActive && status != iam.StatusDisabled {
		return iam.Tenant{}, errors.New("tenant status is invalid")
	}
	if expectedVersion == 0 {
		return iam.Tenant{}, errors.New("tenant resource_version is required")
	}
	now := time.Now().UTC()
	result, err := s.pool.Exec(ctx, `
UPDATE tenants SET name=$2,status=$3,expires_at=$4,resource_version=resource_version+1,updated_at=$5
WHERE id=$1 AND resource_version=$6`, tenantID, name, status, expiresAt, now, expectedVersion)
	if err != nil {
		return iam.Tenant{}, fmt.Errorf("update tenant: %w", err)
	}
	if result.RowsAffected() != 1 {
		if _, lookupErr := s.TenantByID(ctx, tenantID); errors.Is(lookupErr, iam.ErrNotFound) {
			return iam.Tenant{}, lookupErr
		}
		return iam.Tenant{}, iam.ErrConflict
	}
	if status == iam.StatusDisabled {
		if _, err := s.pool.Exec(ctx, `
UPDATE management_sessions SET revoked_at=$2
WHERE revoked_at IS NULL AND account_id IN (SELECT id FROM accounts WHERE tenant_id=$1)`, tenantID, now); err != nil {
			return iam.Tenant{}, fmt.Errorf("revoke disabled tenant sessions: %w", err)
		}
	}
	return s.TenantByID(ctx, tenantID)
}

func (s *Store) TenantPolicy(ctx context.Context, tenantID string) (iam.Policy, error) {
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return iam.Policy{}, err
	}
	return scanPolicy(s.pool.QueryRow(ctx, `
SELECT tenant_id,allowed_protocols,max_forwards,ingress_rate_limit_bps,egress_rate_limit_bps,
	       traffic_quota_bytes,traffic_quota_mode,allow_private_targets,denied_target_cidrs,resource_version,created_at,updated_at
FROM tenant_policies WHERE tenant_id=$1`, tenantID))
}

func (s *Store) UpdateTenantPolicy(ctx context.Context, policy iam.Policy) (iam.Policy, error) {
	policy = iam.CanonicalizePolicy(policy)
	if err := policy.Validate(); err != nil {
		return iam.Policy{}, err
	}
	allowedProtocols, _ := json.Marshal(policy.AllowedProtocols)
	deniedTargets, _ := json.Marshal(policy.DeniedTargetCIDRs)
	now := time.Now().UTC()
	result, err := s.pool.Exec(ctx, `
UPDATE tenant_policies SET
	allowed_protocols=$2,max_forwards=$3,ingress_rate_limit_bps=$4,egress_rate_limit_bps=$5,
	traffic_quota_bytes=$6,traffic_quota_mode=$7,allow_private_targets=$8,denied_target_cidrs=$9,resource_version=resource_version+1,updated_at=$10
WHERE tenant_id=$1 AND resource_version=$11`, policy.TenantID, allowedProtocols, policy.MaxForwards,
		policy.IngressRateLimitBPS, policy.EgressRateLimitBPS, policy.TrafficQuotaBytes, policy.TrafficQuotaMode,
		policy.AllowPrivateTargets, deniedTargets, now, policy.ResourceVersion)
	if err != nil {
		return iam.Policy{}, fmt.Errorf("update tenant policy: %w", err)
	}
	if result.RowsAffected() != 1 {
		if _, lookupErr := s.TenantPolicy(ctx, policy.TenantID); errors.Is(lookupErr, iam.ErrNotFound) {
			return iam.Policy{}, lookupErr
		}
		return iam.Policy{}, iam.ErrConflict
	}
	return s.TenantPolicy(ctx, policy.TenantID)
}

func (s *Store) AccountByUsername(ctx context.Context, username string) (iam.Account, error) {
	username, err := iam.NormalizeUsername(username)
	if err != nil {
		return iam.Account{}, iam.ErrUnauthenticated
	}
	return scanAccount(s.pool.QueryRow(ctx, accountSelect+` WHERE a.username=$1`, username))
}

func (s *Store) AccountByID(ctx context.Context, accountID string) (iam.Account, error) {
	if err := iam.ValidateInternalID("account_id", accountID); err != nil {
		return iam.Account{}, err
	}
	return scanAccount(s.pool.QueryRow(ctx, accountSelect+` WHERE a.id=$1`, accountID))
}

func (s *Store) TenantAccountByTenantID(ctx context.Context, tenantID string) (iam.Account, error) {
	if err := iam.ValidateInternalID("tenant_id", tenantID); err != nil {
		return iam.Account{}, err
	}
	return scanAccount(s.pool.QueryRow(ctx, accountSelect+` WHERE a.tenant_id=$1 AND a.role='tenant'`, tenantID))
}

func (s *Store) ReplaceAccountPassword(ctx context.Context, accountID, passwordHash string, expectedVersion uint64) (iam.Account, error) {
	if err := iam.ValidateInternalID("account_id", accountID); err != nil {
		return iam.Account{}, err
	}
	if len(passwordHash) < 32 || len(passwordHash) > 512 {
		return iam.Account{}, errors.New("account password hash is invalid")
	}
	if expectedVersion == 0 {
		return iam.Account{}, errors.New("account resource_version is required")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return iam.Account{}, fmt.Errorf("begin password replacement: %w", err)
	}
	defer tx.Rollback(ctx)
	now := time.Now().UTC()
	result, err := tx.Exec(ctx, `
UPDATE accounts
SET password_hash=$2,failed_login_count=0,locked_until=NULL,resource_version=resource_version+1,updated_at=$3
WHERE id=$1 AND resource_version=$4`, accountID, passwordHash, now, expectedVersion)
	if err != nil {
		return iam.Account{}, fmt.Errorf("replace account password: %w", err)
	}
	if result.RowsAffected() != 1 {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM accounts WHERE id=$1)`, accountID).Scan(&exists); err != nil {
			return iam.Account{}, fmt.Errorf("check password account: %w", err)
		}
		if !exists {
			return iam.Account{}, iam.ErrNotFound
		}
		return iam.Account{}, iam.ErrConflict
	}
	if _, err := tx.Exec(ctx, `
UPDATE management_sessions SET revoked_at=$2
WHERE account_id=$1 AND revoked_at IS NULL`, accountID, now); err != nil {
		return iam.Account{}, fmt.Errorf("revoke sessions after password replacement: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return iam.Account{}, fmt.Errorf("commit password replacement: %w", err)
	}
	return s.AccountByID(ctx, accountID)
}

// RecoverOwnerPassword is the offline recovery path used by the Controller
// command. The caller must hold the Controller instance lock. Password change,
// session revocation and the recovery audit event commit atomically.
func (s *Store) RecoverOwnerPassword(ctx context.Context, username, passwordHash string) (iam.Account, error) {
	username, err := iam.NormalizeUsername(username)
	if err != nil {
		return iam.Account{}, err
	}
	if len(passwordHash) < 32 || len(passwordHash) > 512 {
		return iam.Account{}, errors.New("account password hash is invalid")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return iam.Account{}, fmt.Errorf("begin Owner password recovery: %w", err)
	}
	defer tx.Rollback(ctx)

	account, err := scanAccount(tx.QueryRow(ctx, accountSelect+` WHERE a.username=$1 AND a.role='owner'`, username))
	if err != nil {
		return iam.Account{}, err
	}
	now := time.Now().UTC()
	result, err := tx.Exec(ctx, `
UPDATE accounts
SET password_hash=$2,failed_login_count=0,locked_until=NULL,resource_version=resource_version+1,updated_at=$3
WHERE id=$1 AND role='owner'`, account.ID, passwordHash, now)
	if err != nil {
		return iam.Account{}, fmt.Errorf("recover Owner password: %w", err)
	}
	if result.RowsAffected() != 1 {
		return iam.Account{}, iam.ErrConflict
	}
	if _, err := tx.Exec(ctx, `
UPDATE management_sessions SET revoked_at=$2
WHERE account_id=$1 AND revoked_at IS NULL`, account.ID, now); err != nil {
		return iam.Account{}, fmt.Errorf("revoke sessions after Owner password recovery: %w", err)
	}
	detail, err := json.Marshal(map[string]string{"username": account.Username})
	if err != nil {
		return iam.Account{}, fmt.Errorf("encode Owner recovery audit: %w", err)
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO management_audit_events(actor_username,actor_role,action,resource_type,resource_id,outcome,detail,created_at)
VALUES ('local-recovery','system','auth.owner_password_recovery','account',$1,'success',$2,$3)`, account.ID, detail, now); err != nil {
		return iam.Account{}, fmt.Errorf("record Owner password recovery: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return iam.Account{}, fmt.Errorf("commit Owner password recovery: %w", err)
	}
	return s.AccountByID(ctx, account.ID)
}

func (s *Store) RecordLoginFailure(ctx context.Context, accountID string, now time.Time) error {
	lockUntil := now.UTC().Add(15 * time.Minute)
	_, err := s.pool.Exec(ctx, `
UPDATE accounts SET failed_login_count=failed_login_count+1,
    locked_until=CASE WHEN failed_login_count+1 >= 5 THEN $2 ELSE locked_until END,
    updated_at=$1
WHERE id=$3`, now.UTC(), lockUntil, accountID)
	if err != nil {
		return fmt.Errorf("record login failure: %w", err)
	}
	return nil
}

func (s *Store) RecordLoginSuccess(ctx context.Context, accountID string, now time.Time) error {
	_, err := s.pool.Exec(ctx, `
UPDATE accounts SET failed_login_count=0,locked_until=NULL,last_login_at=$2,updated_at=$2 WHERE id=$1`, accountID, now.UTC())
	if err != nil {
		return fmt.Errorf("record login success: %w", err)
	}
	return nil
}

func (s *Store) CreateManagementSession(ctx context.Context, accountID string, ttl time.Duration, remoteIP, userAgent string) (string, string, iam.Session, error) {
	if ttl < 5*time.Minute || ttl > 30*24*time.Hour {
		return "", "", iam.Session{}, errors.New("management session TTL must be between five minutes and 30 days")
	}
	account, err := s.AccountByID(ctx, accountID)
	if err != nil {
		return "", "", iam.Session{}, err
	}
	now := time.Now().UTC()
	if err := account.Available(now); err != nil {
		return "", "", iam.Session{}, err
	}
	if account.Role == iam.RoleTenant {
		tenant, err := s.TenantByID(ctx, account.TenantID)
		if err != nil || tenant.Status != iam.StatusActive || tenant.ExpiresAt != nil && !now.Before(*tenant.ExpiresAt) {
			return "", "", iam.Session{}, iam.ErrUnauthenticated
		}
	}
	token, tokenHash, err := iam.NewSecret()
	if err != nil {
		return "", "", iam.Session{}, err
	}
	csrf, csrfHash, err := iam.NewSecret()
	if err != nil {
		return "", "", iam.Session{}, err
	}
	expiresAt := now.Add(ttl)
	if account.ExpiresAt != nil && expiresAt.After(*account.ExpiresAt) {
		expiresAt = *account.ExpiresAt
	}
	if _, err := s.pool.Exec(ctx, `
INSERT INTO management_sessions(token_hash,csrf_hash,account_id,expires_at,created_at,last_seen_at,remote_ip,user_agent)
VALUES ($1,$2,$3,$4,$5,$5,$6,$7)`, tokenHash[:], csrfHash[:], accountID, expiresAt, now, truncate(remoteIP, 128), truncate(userAgent, 512)); err != nil {
		return "", "", iam.Session{}, fmt.Errorf("create management session: %w", err)
	}
	return token, csrf, iam.Session{Account: account, CSRFHash: csrfHash, ExpiresAt: expiresAt}, nil
}

func (s *Store) ManagementSession(ctx context.Context, rawToken string, now time.Time) (iam.Session, error) {
	if len(rawToken) < 32 || len(rawToken) > 128 {
		return iam.Session{}, iam.ErrUnauthenticated
	}
	hash := iam.HashSecret(rawToken)
	var csrf []byte
	var sessionExpires time.Time
	var tenantStatus sql.NullString
	var tenantExpires sql.NullTime
	account, err := scanAccountExtra(s.pool.QueryRow(ctx, `SELECT `+accountSelectColumns+`,s.csrf_hash,s.expires_at,t.status,t.expires_at
FROM accounts a
JOIN management_sessions s ON s.account_id=a.id
LEFT JOIN tenants t ON t.id=a.tenant_id
WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>$2`, hash[:], now.UTC()), &csrf, &sessionExpires, &tenantStatus, &tenantExpires)
	if err != nil {
		if errors.Is(err, iam.ErrNotFound) {
			return iam.Session{}, iam.ErrUnauthenticated
		}
		return iam.Session{}, err
	}
	if err := account.Available(now.UTC()); err != nil || account.Role == iam.RoleTenant && (tenantStatus.String != string(iam.StatusActive) || tenantExpires.Valid && !now.UTC().Before(tenantExpires.Time)) {
		return iam.Session{}, iam.ErrUnauthenticated
	}
	if len(csrf) != 32 {
		return iam.Session{}, iam.ErrUnauthenticated
	}
	var csrfHash [32]byte
	copy(csrfHash[:], csrf)
	_, _ = s.pool.Exec(ctx, `UPDATE management_sessions SET last_seen_at=$2 WHERE token_hash=$1 AND last_seen_at<$3`, hash[:], now.UTC(), now.UTC().Add(-5*time.Minute))
	return iam.Session{Account: account, CSRFHash: csrfHash, ExpiresAt: sessionExpires}, nil
}

func (s *Store) RevokeManagementSession(ctx context.Context, rawToken string, now time.Time) error {
	hash := iam.HashSecret(rawToken)
	_, err := s.pool.Exec(ctx, `UPDATE management_sessions SET revoked_at=$2 WHERE token_hash=$1 AND revoked_at IS NULL`, hash[:], now.UTC())
	if err != nil {
		return fmt.Errorf("revoke management session: %w", err)
	}
	return nil
}

func (s *Store) ListTenantActiveSessions(ctx context.Context, tenantID string, now time.Time) ([]ActiveManagementSession, error) {
	rows, err := s.pool.Query(ctx, `
SELECT s.remote_ip,s.created_at,s.last_seen_at,s.expires_at
FROM management_sessions s
JOIN accounts a ON a.id=s.account_id
WHERE a.tenant_id=$1 AND s.revoked_at IS NULL AND s.expires_at>$2
ORDER BY s.last_seen_at DESC LIMIT 20`, tenantID, now.UTC())
	if err != nil {
		return nil, fmt.Errorf("list active tenant sessions: %w", err)
	}
	defer rows.Close()
	result := make([]ActiveManagementSession, 0)
	for rows.Next() {
		var session ActiveManagementSession
		if err := rows.Scan(&session.SourceIP, &session.StartedAt, &session.LastSeenAt, &session.ExpiresAt); err != nil {
			return nil, fmt.Errorf("scan active tenant session: %w", err)
		}
		result = append(result, session)
	}
	return result, rows.Err()
}

func (s *Store) RecordManagementAudit(ctx context.Context, event iam.AuditEvent) error {
	if event.Action == "" || len(event.Action) > 128 || event.ResourceType == "" || len(event.ResourceType) > 64 {
		return errors.New("management audit event is invalid")
	}
	if event.Outcome != "success" && event.Outcome != "denied" && event.Outcome != "error" {
		return errors.New("management audit outcome is invalid")
	}
	detail := event.Detail
	if detail == nil {
		detail = map[string]any{}
	}
	encoded, err := json.Marshal(detail)
	if err != nil {
		return fmt.Errorf("encode management audit detail: %w", err)
	}
	if len(encoded) > 64<<10 {
		return errors.New("management audit detail is too large")
	}
	var actor any
	if event.ActorAccountID != "" {
		actor = event.ActorAccountID
	}
	var tenant any
	if event.TenantID != "" {
		tenant = event.TenantID
	}
	_, err = s.pool.Exec(ctx, `
INSERT INTO management_audit_events(actor_account_id,actor_username,actor_role,tenant_id,action,resource_type,resource_id,resource_name,outcome,source_ip,detail)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, actor, truncate(event.ActorUsername, 64), event.ActorRole, tenant,
		event.Action, event.ResourceType, truncate(event.ResourceID, 128), truncate(event.ResourceName, 256), event.Outcome, truncate(event.SourceIP, 128), encoded)
	if err != nil {
		return fmt.Errorf("record management audit: %w", err)
	}
	return nil
}

func (s *Store) ListManagementAudit(ctx context.Context, limit, offset int) ([]iam.AuditEvent, error) {
	items, _, err := s.QueryManagementAudit(ctx, ManagementAuditQuery{Limit: limit, Offset: offset})
	return items, err
}

func (s *Store) QueryManagementAudit(ctx context.Context, query ManagementAuditQuery) ([]iam.AuditEvent, int, error) {
	if query.Limit <= 0 || query.Limit > maxAuditPageSize {
		query.Limit = 100
	}
	if query.Offset < 0 {
		query.Offset = 0
	}
	clauses := make([]string, 0, 5)
	arguments := make([]any, 0, 7)
	add := func(clause string, value any) {
		arguments = append(arguments, value)
		clauses = append(clauses, fmt.Sprintf(clause, len(arguments)))
	}
	if value := strings.TrimSpace(query.Actor); value != "" {
		add("LOWER(actor_username) LIKE $%d", "%"+strings.ToLower(value)+"%")
	}
	if value := strings.TrimSpace(query.ActionPrefix); value != "" {
		add("action LIKE $%d", value+"%")
	}
	if value := strings.TrimSpace(query.Outcome); value != "" {
		add("outcome=$%d", value)
	}
	if query.From != nil {
		add("created_at>=$%d", query.From.UTC())
	}
	if query.To != nil {
		add("created_at<$%d", query.To.UTC())
	}
	where := ""
	if len(clauses) != 0 {
		where = " WHERE " + strings.Join(clauses, " AND ")
	}
	var total int
	if err := s.pool.QueryRow(ctx, "SELECT COUNT(*) FROM management_audit_events"+where, arguments...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count management audit: %w", err)
	}
	arguments = append(arguments, query.Limit, query.Offset)
	rows, err := s.pool.Query(ctx, `
SELECT id,actor_account_id,actor_username,actor_role,tenant_id,action,resource_type,resource_id,resource_name,outcome,source_ip,detail,created_at
FROM management_audit_events`+where+fmt.Sprintf(" ORDER BY created_at DESC,id DESC LIMIT $%d OFFSET $%d", len(arguments)-1, len(arguments)), arguments...)
	if err != nil {
		return nil, 0, fmt.Errorf("list management audit: %w", err)
	}
	defer rows.Close()
	result := make([]iam.AuditEvent, 0)
	for rows.Next() {
		var event iam.AuditEvent
		var actorID, tenantID sql.NullString
		var role string
		var detail []byte
		if err := rows.Scan(&event.ID, &actorID, &event.ActorUsername, &role, &tenantID, &event.Action, &event.ResourceType,
			&event.ResourceID, &event.ResourceName, &event.Outcome, &event.SourceIP, &detail, &event.CreatedAt); err != nil {
			return nil, 0, fmt.Errorf("scan management audit: %w", err)
		}
		event.ActorAccountID = actorID.String
		event.TenantID = tenantID.String
		event.ActorRole = iam.Role(role)
		if err := json.Unmarshal(detail, &event.Detail); err != nil {
			return nil, 0, fmt.Errorf("decode management audit detail: %w", err)
		}
		result = append(result, event)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return result, total, nil
}

const accountSelectColumns = `a.id,a.tenant_id,a.username,a.display_name,a.role,a.password_hash,a.status,
       a.failed_login_count,a.locked_until,a.expires_at,a.resource_version,a.last_login_at,a.created_at,a.updated_at`

const accountSelect = `SELECT ` + accountSelectColumns + ` FROM accounts a`

type scanner interface {
	Scan(...any) error
}

func scanAccount(source scanner) (iam.Account, error) {
	return scanAccountExtra(source)
}

func scanAccountExtra(source scanner, extra ...any) (iam.Account, error) {
	var account iam.Account
	var lockedUntil, expiresAt, lastLogin sql.NullTime
	var tenantIDString sql.NullString
	var role, status string
	arguments := []any{&account.ID, &tenantIDString, &account.Username, &account.DisplayName, &role, &account.PasswordHash, &status,
		&account.FailedLoginCount, &lockedUntil, &expiresAt, &account.ResourceVersion, &lastLogin, &account.CreatedAt, &account.UpdatedAt}
	arguments = append(arguments, extra...)
	if err := source.Scan(arguments...); errors.Is(err, sql.ErrNoRows) {
		return iam.Account{}, iam.ErrNotFound
	} else if err != nil {
		return iam.Account{}, fmt.Errorf("scan account: %w", err)
	}
	account.TenantID = tenantIDString.String
	account.Role = iam.Role(role)
	account.Status = iam.Status(status)
	if lockedUntil.Valid {
		account.LockedUntil = &lockedUntil.Time
	}
	if expiresAt.Valid {
		account.ExpiresAt = &expiresAt.Time
	}
	if lastLogin.Valid {
		account.LastLoginAt = &lastLogin.Time
	}
	return account, nil
}

func scanTenant(source scanner) (iam.Tenant, error) {
	var tenant iam.Tenant
	var status string
	var expiresAt sql.NullTime
	if err := source.Scan(&tenant.ID, &tenant.Name, &status, &expiresAt, &tenant.ResourceVersion, &tenant.CreatedAt, &tenant.UpdatedAt); errors.Is(err, sql.ErrNoRows) {
		return iam.Tenant{}, iam.ErrNotFound
	} else if err != nil {
		return iam.Tenant{}, fmt.Errorf("scan tenant: %w", err)
	}
	tenant.Status = iam.Status(status)
	if expiresAt.Valid {
		tenant.ExpiresAt = &expiresAt.Time
	}
	return tenant, nil
}

func scanPolicy(source scanner) (iam.Policy, error) {
	var policy iam.Policy
	var allowedProtocols, deniedTargets []byte
	var trafficQuotaMode string
	var allowPrivateTargets int64
	if err := source.Scan(&policy.TenantID, &allowedProtocols, &policy.MaxForwards, &policy.IngressRateLimitBPS,
		&policy.EgressRateLimitBPS, &policy.TrafficQuotaBytes, &trafficQuotaMode, &allowPrivateTargets, &deniedTargets, &policy.ResourceVersion,
		&policy.CreatedAt, &policy.UpdatedAt); errors.Is(err, sql.ErrNoRows) {
		return iam.Policy{}, iam.ErrNotFound
	} else if err != nil {
		return iam.Policy{}, fmt.Errorf("scan tenant policy: %w", err)
	}
	policy.AllowPrivateTargets = allowPrivateTargets == 1
	for _, item := range []struct {
		data   []byte
		target any
	}{
		{allowedProtocols, &policy.AllowedProtocols}, {deniedTargets, &policy.DeniedTargetCIDRs},
	} {
		if err := json.Unmarshal(item.data, item.target); err != nil {
			return iam.Policy{}, fmt.Errorf("decode tenant policy: %w", err)
		}
	}
	policy.TrafficQuotaMode = iam.TrafficQuotaMode(trafficQuotaMode)
	return policy, nil
}

func isUniqueViolation(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "unique constraint") || strings.Contains(message, "constraint failed")
}

func truncate(value string, maximum int) string {
	if len(value) <= maximum {
		return value
	}
	return value[:maximum]
}
