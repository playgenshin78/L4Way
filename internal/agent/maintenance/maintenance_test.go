package maintenance

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"l4way.local/l4way/internal/release"
)

func TestExtractAgentVerifiesReleaseLayout(t *testing.T) {
	root := t.TempDir()
	archivePath := filepath.Join(root, "release.tar.gz")
	binaryName := "l4way-agent-linux-" + runtime.GOARCH
	binary := []byte("test-agent-binary")
	checksum := sha256.Sum256(binary)
	entries := map[string][]byte{
		"l4way-test/bin/" + binaryName: binary,
		"l4way-test/SHA256SUMS":        []byte(fmt.Sprintf("%x  bin/%s\n", checksum, binaryName)),
		"l4way-test/VERSION":           []byte("beta.test\n"),
	}
	writeTestArchive(t, archivePath, entries)

	destination := filepath.Join(root, "agent")
	manifest, version, err := extractAgent(archivePath, binaryName, destination)
	if err != nil {
		t.Fatal(err)
	}
	installed, err := os.ReadFile(destination)
	if err != nil || string(installed) != string(binary) {
		t.Fatalf("installed=%q err=%v", installed, err)
	}
	if version != "beta.test" || !strings.Contains(string(manifest), "bin/"+binaryName) {
		t.Fatalf("version=%q manifest=%q", version, manifest)
	}
}

func TestLoadRequestRejectsTrailingJSON(t *testing.T) {
	path := filepath.Join(t.TempDir(), "request.json")
	if err := os.WriteFile(path, []byte(`{"version":1} {"action":"upgrade"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadRequest(path); err == nil || !strings.Contains(err.Error(), "exactly one JSON object") {
		t.Fatalf("error=%v", err)
	}
}

func TestRequestIsRestrictedToStandardInstallationPaths(t *testing.T) {
	request := Request{
		Version:               RequestVersion,
		Action:                ActionUninstall,
		DestinationExecutable: "/tmp/l4way-agent",
		AgentUnitPath:         DefaultAgentUnitPath,
		MaintenanceUnitPath:   DefaultMaintenanceUnitPath,
		IdentityDirectory:     DefaultIdentityDirectory,
		StateDirectory:        DefaultStateDirectory,
	}
	if err := request.Validate(); err == nil || !strings.Contains(err.Error(), "standard L4Way installation paths") {
		t.Fatalf("error=%v", err)
	}
}

func TestPinReleaseSigningPublicKeyRefusesImplicitRotation(t *testing.T) {
	stateDirectory := t.TempDir()
	first := ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize)).Public().(ed25519.PublicKey)
	second := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize)).Public().(ed25519.PublicKey)
	firstEncoded := release.EncodePublicKey(first)

	if err := PinReleaseSigningPublicKey(stateDirectory, firstEncoded); err != nil {
		t.Fatal(err)
	}
	if err := PinReleaseSigningPublicKey(stateDirectory, firstEncoded); err != nil {
		t.Fatalf("pinning the same key again: %v", err)
	}
	if err := PinReleaseSigningPublicKey(stateDirectory, release.EncodePublicKey(second)); err == nil || !strings.Contains(err.Error(), "differs") {
		t.Fatalf("unexpected implicit rotation result: %v", err)
	}
	encoded, err := os.ReadFile(ReleaseSigningPublicKeyPath(stateDirectory))
	if err != nil || strings.TrimSpace(string(encoded)) != firstEncoded {
		t.Fatalf("pinned key changed: value=%q err=%v", encoded, err)
	}
}

func writeTestArchive(t *testing.T, destination string, entries map[string][]byte) {
	t.Helper()
	file, err := os.Create(destination)
	if err != nil {
		t.Fatal(err)
	}
	gzipWriter := gzip.NewWriter(file)
	tarWriter := tar.NewWriter(gzipWriter)
	for name, content := range entries {
		if err := tarWriter.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(content)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tarWriter.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	if err := tarWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
}
