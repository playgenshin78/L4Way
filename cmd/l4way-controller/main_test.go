package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/release"
	"l4way.local/l4way/internal/securechannel"
)

func requireUnixFileSemantics(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix file permissions and absolute path semantics")
	}
}

func TestRunVersionReportsControllerCompatibility(t *testing.T) {
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{"version"}, &stdout, &stderr); code != 0 {
		t.Fatalf("version code=%d stderr=%s", code, stderr.String())
	}
	for _, field := range []string{`"controller_version"`, `"agent_min_version"`, `"schema_version"`} {
		if !strings.Contains(stdout.String(), field) {
			t.Fatalf("version output missing %s: %s", field, stdout.String())
		}
	}
}

func TestRunBackupDoesNotMigrateSourceDatabase(t *testing.T) {
	directory := t.TempDir()
	databasePath := filepath.Join(directory, "legacy.db")
	controllerKeyPath := filepath.Join(directory, "controller-noise.key")
	archivePath := filepath.Join(directory, "controller-backup.tar.gz")

	database, err := sql.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`CREATE TABLE backup_sentinel (value TEXT NOT NULL)`); err != nil {
		database.Close()
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if err := securechannel.WriteKeyPair(controllerKeyPath, identity); err != nil {
		t.Fatal(err)
	}

	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{
		"backup", "--database", databasePath, "--controller-key", controllerKeyPath, "--out", archivePath,
	}, &stdout, &stderr); code != 0 {
		t.Fatalf("backup code=%d stderr=%s", code, stderr.String())
	}

	database, err = sql.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	var migrationTables int
	if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='l4way_schema_migrations'`).Scan(&migrationTables); err != nil {
		t.Fatal(err)
	}
	if migrationTables != 0 {
		t.Fatal("backup unexpectedly migrated the source database")
	}
}

func TestReleaseVersionAtLeast(t *testing.T) {
	for _, test := range []struct {
		current  string
		required string
		want     bool
	}{
		{current: "2.0.0", required: "2.0.0", want: true},
		{current: "2.1.0", required: "2.0.9", want: true},
		{current: "1.9.9", required: "2.0.0", want: false},
		{current: "2.0.0-rc.2", required: "2.0.0-rc.2", want: true},
		{current: "2.0.0-rc.1", required: "2.0.0-rc.2", want: false},
	} {
		if got := releaseVersionAtLeast(test.current, test.required); got != test.want {
			t.Errorf("releaseVersionAtLeast(%q,%q)=%v want %v", test.current, test.required, got, test.want)
		}
	}
}

func TestOwnerInitIfMissingPreservesExistingPassword(t *testing.T) {
	requireUnixFileSemantics(t)
	directory := t.TempDir()
	databasePath := filepath.Join(directory, "l4way.db")
	firstPasswordPath := filepath.Join(directory, "owner-password")
	secondPasswordPath := filepath.Join(directory, "replacement-password")
	if err := os.WriteFile(firstPasswordPath, []byte("first-owner-password-value\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secondPasswordPath, []byte("replacement-password-value\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{
		"owner-init", "--database", databasePath, "--username", "owner",
		"--display-name", "Owner", "--password-file", firstPasswordPath,
	}, &stdout, &stderr); code != 0 {
		t.Fatalf("first owner-init code=%d stderr=%s", code, stderr.String())
	}

	stdout.Reset()
	stderr.Reset()
	if code := run([]string{
		"owner-init", "--database", databasePath, "--username", "owner",
		"--display-name", "Owner", "--password-file", secondPasswordPath, "--if-missing",
	}, &stdout, &stderr); code != 0 {
		t.Fatalf("idempotent owner-init code=%d stderr=%s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"created": false`) {
		t.Fatalf("idempotent owner-init output=%s", stdout.String())
	}

	repository, err := store.Open(context.Background(), databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	account, err := repository.AccountByUsername(context.Background(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	if !iam.VerifyPassword(account.PasswordHash, "first-owner-password-value") {
		t.Fatal("original Owner password no longer works")
	}
	if iam.VerifyPassword(account.PasswordHash, "replacement-password-value") {
		t.Fatal("--if-missing replaced the existing Owner password")
	}
}

func TestOwnerResetPasswordRevokesSessionsAndAudits(t *testing.T) {
	requireUnixFileSemantics(t)
	directory := t.TempDir()
	databasePath := filepath.Join(directory, "l4way.db")
	oldPasswordPath := filepath.Join(directory, "old-password")
	newPasswordPath := filepath.Join(directory, "new-password")
	if err := os.WriteFile(oldPasswordPath, []byte("first-owner-password-value\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(newPasswordPath, []byte("recovered-owner-password-value\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{
		"owner-init", "--database", databasePath, "--username", "owner",
		"--display-name", "Owner", "--password-file", oldPasswordPath,
	}, &stdout, &stderr); code != 0 {
		t.Fatalf("owner-init code=%d stderr=%s", code, stderr.String())
	}

	repository, err := store.Open(context.Background(), databasePath)
	if err != nil {
		t.Fatal(err)
	}
	account, err := repository.AccountByUsername(context.Background(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	rawSession, _, _, err := repository.CreateManagementSession(context.Background(), account.ID, time.Hour, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	repository.Close()

	stdout.Reset()
	stderr.Reset()
	if code := run([]string{
		"owner-reset-password", "--database", databasePath, "--username", "owner",
		"--password-file", newPasswordPath, "--yes",
	}, &stdout, &stderr); code != 0 {
		t.Fatalf("owner-reset-password code=%d stderr=%s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"recovered": true`) || !strings.Contains(stdout.String(), `"sessions_revoked": true`) {
		t.Fatalf("recovery output=%s", stdout.String())
	}

	repository, err = store.Open(context.Background(), databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	account, err = repository.AccountByUsername(context.Background(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	if iam.VerifyPassword(account.PasswordHash, "first-owner-password-value") {
		t.Fatal("old Owner password still works")
	}
	if !iam.VerifyPassword(account.PasswordHash, "recovered-owner-password-value") {
		t.Fatal("recovered Owner password does not work")
	}
	if _, err := repository.ManagementSession(context.Background(), rawSession, time.Now().UTC()); !errors.Is(err, iam.ErrUnauthenticated) {
		t.Fatalf("pre-recovery session remains valid: %v", err)
	}
	events, err := repository.ListManagementAudit(context.Background(), 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) == 0 || events[0].Action != "auth.owner_password_recovery" || events[0].ActorRole != "system" {
		t.Fatalf("recovery audit missing: %#v", events)
	}
}

func TestOwnerResetPasswordRefusesMissingDatabase(t *testing.T) {
	passwordPath := filepath.Join(t.TempDir(), "password")
	if err := os.WriteFile(passwordPath, []byte("recovered-owner-password-value\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	code := run([]string{
		"owner-reset-password", "--database", filepath.Join(t.TempDir(), "missing.db"),
		"--password-file", passwordPath, "--yes",
	}, &stdout, &stderr)
	if code == 0 || !strings.Contains(stderr.String(), "database does not exist") {
		t.Fatalf("code=%d stderr=%s", code, stderr.String())
	}
}

func TestOwnerRecoveryUsesServiceLockForInstalledDatabase(t *testing.T) {
	requireUnixFileSemantics(t)
	if got := defaultOwnerRecoveryLockPath("/var/lib/l4way-controller/l4way.db"); got != "/run/l4way-controller/controller.lock" {
		t.Fatalf("installed database lock=%q", got)
	}
	if got := defaultOwnerRecoveryLockPath("/tmp/isolated.db"); got != "/tmp/isolated.db.controller.lock" {
		t.Fatalf("isolated database lock=%q", got)
	}
}

func TestEnsureNodeIsIdempotent(t *testing.T) {
	databasePath := filepath.Join(t.TempDir(), "l4way.db")
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{"ensure-node", "--database", databasePath, "--node-id", "node-a"}, &stdout, &stderr); code != 0 {
		t.Fatalf("first ensure-node code=%d stderr=%s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"created": true`) {
		t.Fatalf("first ensure-node output=%s", stdout.String())
	}
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"ensure-node", "--database", databasePath, "--node-id", "node-a"}, &stdout, &stderr); code != 0 {
		t.Fatalf("second ensure-node code=%d stderr=%s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), `"created": false`) {
		t.Fatalf("second ensure-node output=%s", stdout.String())
	}
}

func TestReleaseSignCreatesVerifiableDetachedSignature(t *testing.T) {
	directory := t.TempDir()
	controllerKeyPath := filepath.Join(directory, "controller-noise.key")
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if err := securechannel.WriteKeyPair(controllerKeyPath, identity); err != nil {
		t.Fatal(err)
	}
	checksum := strings.Repeat("a", 64)
	checksumPath := filepath.Join(directory, "l4way.tar.gz.sha256")
	if err := os.WriteFile(checksumPath, []byte(checksum+"  l4way.tar.gz\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var stdout bytes.Buffer
	var stderr bytes.Buffer
	if code := run([]string{"release-sign", "--checksum-file", checksumPath, "--controller-key", controllerKeyPath}, &stdout, &stderr); code != 0 {
		t.Fatalf("release-sign code=%d stderr=%s", code, stderr.String())
	}
	signature, err := os.ReadFile(checksumPath + ".sig")
	if err != nil {
		t.Fatal(err)
	}
	publicKey, _, err := release.DeriveKeyPair(identity.Private)
	if err != nil {
		t.Fatal(err)
	}
	if err := release.VerifyChecksum(checksum, string(signature), publicKey); err != nil {
		t.Fatalf("generated signature does not verify: %v", err)
	}
}

func TestResolveNodeReleaseSigningPublicKey(t *testing.T) {
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}

	disabled, err := resolveNodeReleaseSigningPublicKey(identity, "", "", "")
	if err != nil || disabled != "" {
		t.Fatalf("disabled one-click configuration = %q, %v", disabled, err)
	}

	derived, err := resolveNodeReleaseSigningPublicKey(identity, "https://downloads.example/install.sh", "https://downloads.example/l4way.tar.gz", "")
	if err != nil {
		t.Fatal(err)
	}
	expectedPublicKey, _, err := release.DeriveKeyPair(identity.Private)
	if err != nil {
		t.Fatal(err)
	}
	if derived != release.EncodePublicKey(expectedPublicKey) {
		t.Fatalf("derived release key = %q", derived)
	}

	provided, err := resolveNodeReleaseSigningPublicKey(identity, "https://downloads.example/install.sh", "https://downloads.example/l4way.tar.gz", " supplied-key ")
	if err != nil || provided != "supplied-key" {
		t.Fatalf("provided release key = %q, %v", provided, err)
	}
}
