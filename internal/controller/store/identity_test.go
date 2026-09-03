package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/spec"
)

func TestIdentityTenantPolicySessionAndAudit(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	var migrationCount int
	if err := repository.pool.QueryRow(ctx, `SELECT COUNT(*) FROM l4way_schema_migrations`).Scan(&migrationCount); err != nil || migrationCount != 11 {
		t.Fatalf("migration count = %d, err = %v", migrationCount, err)
	}

	ownerHash, err := iam.HashPassword("owner-password-for-tests")
	if err != nil {
		t.Fatal(err)
	}
	owner, err := repository.CreateOwner(ctx, "Owner", "Primary Owner", ownerHash)
	if err != nil {
		t.Fatal(err)
	}
	if owner.Username != "owner" || owner.Role != iam.RoleOwner {
		t.Fatalf("owner = %+v", owner)
	}
	if _, err := repository.CreateOwner(ctx, "owner-2", "Other Owner", ownerHash); !errors.Is(err, iam.ErrConflict) {
		t.Fatalf("second Owner error = %v, want conflict", err)
	}

	tenantHash, err := iam.HashPassword("tenant-password-for-tests")
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().UTC().Add(24 * time.Hour)
	tenant, tenantAccount, policy, err := repository.CreateTenant(ctx, TenantCreate{
		ID: "tenant-a", Name: "Tenant A", Username: "tenant-a", DisplayName: "Tenant A", PasswordHash: tenantHash, ExpiresAt: &expires,
	})
	if err != nil {
		t.Fatal(err)
	}
	if tenantAccount.TenantID != tenant.ID || tenantAccount.Role != iam.RoleTenant || policy.MaxForwards != 0 {
		t.Fatalf("tenant=%+v account=%+v policy=%+v", tenant, tenantAccount, policy)
	}

	initialPolicy := iam.EmptyPolicy("")
	initialPolicy.AllowedProtocols = []spec.Protocol{spec.ProtocolTCP}
	initialPolicy.MaxForwards = 2
	initialPolicy.AllowPrivateTargets = true
	initialPolicy.DeniedTargetCIDRs = []string{"192.0.2.0/24"}
	initialTenant, initialAccount, createdPolicy, err := repository.CreateTenant(ctx, TenantCreate{
		ID: "tenant-b", Name: "Tenant B", Username: "tenant-b", DisplayName: "Tenant B",
		PasswordHash: tenantHash, InitialPolicy: &initialPolicy,
	})
	if err != nil {
		t.Fatal(err)
	}
	if createdPolicy.TenantID != initialTenant.ID || createdPolicy.MaxForwards != 2 ||
		!createdPolicy.AllowPrivateTargets || len(createdPolicy.DeniedTargetCIDRs) != 1 || initialAccount.TenantID != initialTenant.ID {
		t.Fatalf("atomic initial tenant policy was not preserved: tenant=%+v account=%+v policy=%+v", initialTenant, initialAccount, createdPolicy)
	}
	if count, err := repository.CountTenants(ctx); err != nil || count != 2 {
		t.Fatalf("tenant count = %d, err = %v", count, err)
	}
	policy.AllowedProtocols = []spec.Protocol{spec.ProtocolUDP, spec.ProtocolTCP}
	policy.MaxForwards = 4
	policy.AllowPrivateTargets = true
	policy.DeniedTargetCIDRs = []string{"10.0.0.0/8"}
	updatedPolicy, err := repository.UpdateTenantPolicy(ctx, policy)
	if err != nil {
		t.Fatal(err)
	}
	if updatedPolicy.ResourceVersion != 2 || updatedPolicy.AllowedProtocols[0] != spec.ProtocolTCP || !updatedPolicy.AllowPrivateTargets {
		t.Fatalf("updated policy = %+v", updatedPolicy)
	}
	if _, err := repository.UpdateTenantPolicy(ctx, policy); !errors.Is(err, iam.ErrConflict) {
		t.Fatalf("stale policy error = %v, want conflict", err)
	}

	token, csrf, session, err := repository.CreateManagementSession(ctx, owner.ID, time.Hour, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	loaded, err := repository.ManagementSession(ctx, token, time.Now().UTC())
	if err != nil || loaded.Account.ID != owner.ID || loaded.CSRFHash != iam.HashSecret(csrf) || session.ExpiresAt.IsZero() {
		t.Fatalf("loaded session = %+v, err = %v", loaded, err)
	}
	if err := repository.RevokeManagementSession(ctx, token, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.ManagementSession(ctx, token, time.Now().UTC()); !errors.Is(err, iam.ErrUnauthenticated) {
		t.Fatalf("revoked session error = %v", err)
	}
	passwordToken, _, _, err := repository.CreateManagementSession(ctx, owner.ID, time.Hour, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	replacementHash, err := iam.HashPassword("replacement-owner-password")
	if err != nil {
		t.Fatal(err)
	}
	replaced, err := repository.ReplaceAccountPassword(ctx, owner.ID, replacementHash, owner.ResourceVersion)
	if err != nil {
		t.Fatal(err)
	}
	if replaced.ResourceVersion != owner.ResourceVersion+1 || !iam.VerifyPassword(replaced.PasswordHash, "replacement-owner-password") {
		t.Fatalf("replaced account = %+v", replaced)
	}
	if _, err := repository.ManagementSession(ctx, passwordToken, time.Now().UTC()); !errors.Is(err, iam.ErrUnauthenticated) {
		t.Fatalf("password replacement did not revoke session: %v", err)
	}

	tenantToken, _, _, err := repository.CreateManagementSession(ctx, tenantAccount.ID, time.Hour, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.UpdateTenant(ctx, tenant.ID, tenant.Name, iam.StatusDisabled, tenant.ExpiresAt, tenant.ResourceVersion); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.ManagementSession(ctx, tenantToken, time.Now().UTC()); !errors.Is(err, iam.ErrUnauthenticated) {
		t.Fatalf("disabled tenant session error = %v", err)
	}

	if err := repository.RecordManagementAudit(ctx, iam.AuditEvent{ActorAccountID: owner.ID, ActorUsername: owner.Username, ActorRole: owner.Role,
		Action: "tenant.create", ResourceType: "tenant", ResourceID: tenant.ID, ResourceName: tenant.Name, Outcome: "success", Detail: map[string]any{"test": true}}); err != nil {
		t.Fatal(err)
	}
	events, err := repository.ListManagementAudit(ctx, 10, 0)
	if err != nil || len(events) != 1 || events[0].ResourceID != tenant.ID || events[0].ResourceName != tenant.Name {
		t.Fatalf("audit events = %+v, err = %v", events, err)
	}
	filtered, total, err := repository.QueryManagementAudit(ctx, ManagementAuditQuery{Limit: 10, Actor: "own", ActionPrefix: "tenant.", Outcome: "success"})
	if err != nil || total != 1 || len(filtered) != 1 || filtered[0].ID != events[0].ID {
		t.Fatalf("filtered audit events = %+v, total=%d, err=%v", filtered, total, err)
	}

	for index := 0; index < 5; index++ {
		if err := repository.RecordLoginFailure(ctx, owner.ID, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
	}
	locked, err := repository.AccountByID(ctx, owner.ID)
	if err != nil || locked.LockedUntil == nil || locked.Available(time.Now().UTC()) == nil {
		t.Fatalf("locked account = %+v, err = %v", locked, err)
	}
}

func TestPrivateTargetMigrationPreservesExistingTenantsButNewTenantsDefaultDenied(t *testing.T) {
	ctx := context.Background()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if _, err := repository.pool.Exec(ctx, `CREATE TABLE l4way_schema_migrations (version INTEGER PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	legacyPaths := []string{
		"migrations/001_sqlite.sql", "migrations/002_identity.sql", "migrations/003_tunnels.sql",
		"migrations/004_direct_lines.sql", "migrations/005_line_only_tenant_policy.sql", "migrations/006_tenant_quota_windows.sql",
	}
	for index, path := range legacyPaths {
		script, err := migrations.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := repository.pool.Exec(ctx, string(script)); err != nil {
			t.Fatalf("apply legacy migration %s: %v", path, err)
		}
		if _, err := repository.pool.Exec(ctx, `INSERT INTO l4way_schema_migrations(version) VALUES ($1)`, index+1); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := repository.pool.Exec(ctx, `INSERT INTO tenants(id,name,status) VALUES ('tenant-legacy','Legacy','active')`); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.pool.Exec(ctx, `INSERT INTO tenant_policies(tenant_id,allowed_protocols) VALUES ('tenant-legacy','["tcp"]')`); err != nil {
		t.Fatal(err)
	}
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	legacy, err := repository.TenantPolicy(ctx, "tenant-legacy")
	if err != nil || !legacy.AllowPrivateTargets {
		t.Fatalf("legacy private-target access was not preserved: policy=%+v err=%v", legacy, err)
	}
	passwordHash, err := iam.HashPassword("new-tenant-password-for-tests")
	if err != nil {
		t.Fatal(err)
	}
	_, _, created, err := repository.CreateTenant(ctx, TenantCreate{
		ID: "tenant-new", Name: "New", Username: "tenant-new", DisplayName: "New", PasswordHash: passwordHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.AllowPrivateTargets {
		t.Fatalf("new tenant unexpectedly received private-target access: %+v", created)
	}
}
