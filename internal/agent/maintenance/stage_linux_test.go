//go:build linux

package maintenance

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"l4way.local/l4way/internal/release"
)

func TestStageUpgradeDownloadsAndVerifiesRelease(t *testing.T) {
	root := t.TempDir()
	archivePath := filepath.Join(root, "release.tar.gz")
	binaryName := "l4way-agent-linux-" + runtime.GOARCH
	binary := []byte("downloaded-test-agent")
	innerChecksum := sha256.Sum256(binary)
	writeTestArchive(t, archivePath, map[string][]byte{
		"l4way-test/bin/" + binaryName: binary,
		"l4way-test/SHA256SUMS":        []byte(fmt.Sprintf("%x  bin/%s\n", innerChecksum, binaryName)),
		"l4way-test/VERSION":           []byte("beta.download-test\n"),
	})
	archive, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	outerChecksum := sha256.Sum256(archive)
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signature, err := release.SignChecksum(fmt.Sprintf("%x", outerChecksum), privateKey)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/release.tar.gz":
			_, _ = writer.Write(archive)
		case "/release.tar.gz.sha256":
			_, _ = fmt.Fprintf(writer, "%x  release.tar.gz\n", outerChecksum)
		case "/release.tar.gz.sha256.sig":
			_, _ = writer.Write([]byte(signature))
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	stateDirectory := filepath.Join(root, "state")
	result, err := stageUpgrade(
		context.Background(),
		server.URL+"/release.tar.gz",
		server.URL+"/release.tar.gz.sha256",
		stateDirectory,
		publicKey,
		server.Client(),
	)
	if err != nil {
		t.Fatal(err)
	}
	staged, err := os.ReadFile(result.Path)
	if err != nil || string(staged) != string(binary) {
		t.Fatalf("staged=%q err=%v", staged, err)
	}
	if result.Version != "beta.download-test" {
		t.Fatalf("version=%q", result.Version)
	}
}

func TestStageUpgradeRejectsInvalidReleaseSignature(t *testing.T) {
	publicKey, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/release.tar.gz.sha256":
			_, _ = fmt.Fprintln(writer, strings.Repeat("0", sha256.Size*2)+"  release.tar.gz")
		case "/release.tar.gz.sha256.sig":
			_, _ = fmt.Fprint(writer, "not-a-valid-signature")
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	_, err = stageUpgrade(
		context.Background(),
		server.URL+"/release.tar.gz",
		server.URL+"/release.tar.gz.sha256",
		filepath.Join(t.TempDir(), "state"),
		publicKey,
		server.Client(),
	)
	if err == nil || !strings.Contains(err.Error(), "verify release signature") {
		t.Fatalf("invalid signature was accepted: %v", err)
	}
}
