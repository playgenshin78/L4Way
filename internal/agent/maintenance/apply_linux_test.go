//go:build linux

package maintenance

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestServiceTransitionAcceptedOnlyForSIGTERM(t *testing.T) {
	terminated := exec.Command("sh", "-c", "kill -TERM $$").Run()
	if terminated == nil || !serviceTransitionAccepted(terminated) {
		t.Fatalf("SIGTERM transition error was not accepted: %v", terminated)
	}
	failed := exec.Command("sh", "-c", "exit 1").Run()
	if failed == nil || serviceTransitionAccepted(failed) {
		t.Fatalf("ordinary exit failure was accepted: %v", failed)
	}
	if serviceTransitionAccepted(errors.New("signal: terminated")) {
		t.Fatal("plain error text must not be accepted as a process SIGTERM")
	}
}

func TestApplyUpgradeInstallsVerifiedExecutable(t *testing.T) {
	root := t.TempDir()
	maintenanceDirectory := filepath.Join(root, "maintenance")
	if err := os.MkdirAll(maintenanceDirectory, 0o700); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(root, "l4way-agent")
	staged := filepath.Join(maintenanceDirectory, "l4way-agent.new")
	requestPath := filepath.Join(maintenanceDirectory, "request.json")
	writeExecutable(t, destination, "#!/bin/sh\nprintf 'old'\n")
	writeExecutable(t, staged, "#!/bin/sh\nprintf '{\"agent_version\":\"new\"}\\n'\n")
	if err := os.WriteFile(requestPath, []byte("request"), 0o600); err != nil {
		t.Fatal(err)
	}
	request := Request{DestinationExecutable: destination, StagedBinary: staged}
	if err := applyUpgrade(context.Background(), request, requestPath); err != nil {
		t.Fatal(err)
	}
	installed, err := os.ReadFile(destination)
	if err != nil || !strings.Contains(string(installed), "agent_version") {
		t.Fatalf("installed=%q err=%v", installed, err)
	}
	if _, err := os.Stat(staged); !os.IsNotExist(err) {
		t.Fatalf("staged binary still exists: %v", err)
	}
}

func TestApplyUpgradeRollsBackFailedExecutable(t *testing.T) {
	root := t.TempDir()
	maintenanceDirectory := filepath.Join(root, "maintenance")
	if err := os.MkdirAll(maintenanceDirectory, 0o700); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(root, "l4way-agent")
	staged := filepath.Join(maintenanceDirectory, "l4way-agent.new")
	requestPath := filepath.Join(maintenanceDirectory, "request.json")
	writeExecutable(t, destination, "#!/bin/sh\nprintf 'old'\n")
	writeExecutable(t, staged, "#!/bin/sh\nexit 1\n")
	if err := os.WriteFile(requestPath, []byte("request"), 0o600); err != nil {
		t.Fatal(err)
	}
	request := Request{DestinationExecutable: destination, StagedBinary: staged}
	if err := applyUpgrade(context.Background(), request, requestPath); err == nil {
		t.Fatal("expected verification failure")
	}
	installed, err := os.ReadFile(destination)
	if err != nil || !strings.Contains(string(installed), "old") {
		t.Fatalf("rollback=%q err=%v", installed, err)
	}
}

func TestApplyUninstallRemovesInstallationAfterDisablingService(t *testing.T) {
	root := t.TempDir()
	logPath := filepath.Join(root, "systemctl.log")
	t.Setenv("L4WAY_TEST_SYSTEMCTL_LOG", logPath)
	systemctl := filepath.Join(root, "systemctl")
	writeExecutable(t, systemctl, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$L4WAY_TEST_SYSTEMCTL_LOG\"\n")
	stateDirectory := filepath.Join(root, "state")
	identityDirectory := filepath.Join(stateDirectory, "identity")
	maintenanceDirectory := filepath.Join(stateDirectory, "maintenance")
	if err := os.MkdirAll(identityDirectory, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(maintenanceDirectory, 0o700); err != nil {
		t.Fatal(err)
	}
	request := Request{
		AgentUnitPath:         filepath.Join(root, "l4way-agent.service"),
		MaintenanceUnitPath:   filepath.Join(root, "l4way-agent-maintenance.service"),
		DestinationExecutable: filepath.Join(root, "l4way-agent"),
		IdentityDirectory:     identityDirectory,
		StateDirectory:        stateDirectory,
	}
	sysctlPath := filepath.Join(root, "90-l4way-forwarding.conf")
	requestPath := filepath.Join(maintenanceDirectory, "request.json")
	stateFiles := []string{
		filepath.Join(identityDirectory, "identity.json"),
		filepath.Join(stateDirectory, "state.json"),
		filepath.Join(stateDirectory, "wireguard.key"),
		filepath.Join(maintenanceDirectory, "l4way-agent.previous"),
	}
	for _, path := range append([]string{request.AgentUnitPath, request.MaintenanceUnitPath, request.DestinationExecutable, sysctlPath, requestPath}, stateFiles...) {
		if err := os.WriteFile(path, []byte("test"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := applyUninstall(context.Background(), request, requestPath, systemctl, sysctlPath); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{request.AgentUnitPath, request.MaintenanceUnitPath, request.DestinationExecutable, sysctlPath, request.StateDirectory} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("uninstall left %s: %v", path, err)
		}
	}
	commands, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(commands), "disable l4way-agent.service") || !strings.Contains(string(commands), "daemon-reload") {
		t.Fatalf("systemctl calls=%q", commands)
	}
}

func writeExecutable(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
}
