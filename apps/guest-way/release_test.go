//go:build waytest

package main

import (
	"bytes"
	"debug/buildinfo"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
)

func releasedProgram(t *testing.T) string {
	t.Helper()
	path := os.Getenv("GUEST_WAY_RELEASE")
	if path == "" {
		t.Skip("no released program for this processor")
	}
	return path
}

func TestTheReleasedProgramSpeaksOnlyToTailscaleAndNeverOfItself(t *testing.T) {
	t.Parallel()
	path := releasedProgram(t)
	text, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	own, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	tests, err := os.ReadFile(own)
	if err != nil {
		t.Fatal(err)
	}
	for _, never := range []string{"logtail.(*Logger).upload", "tailnode.log.tailscale.io", "main.testIssuer"} {
		if !bytes.Contains(tests, []byte(never)) {
			t.Errorf("%s would not be found", never)
		}
		if bytes.Contains(text, []byte(never)) {
			t.Errorf("it holds %s", never)
		}
	}
	about, err := buildinfo.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	tags := ""
	for _, setting := range about.Settings {
		if setting.Key == "-tags" {
			tags = setting.Value
		}
	}
	if !strings.Contains(tags, "ts_omit_logtail") || strings.Contains(tags, "waytest") {
		t.Errorf("it was built with %q", tags)
	}
}

func TestTheReleasedProgramTakesNoControlServer(t *testing.T) {
	t.Parallel()
	command := exec.Command(releasedProgram(t), privateFolder(t), `{"control":"http://127.0.0.1:1"}`)
	if err := command.Run(); err == nil || command.ProcessState.ExitCode() != 2 {
		t.Fatalf("it went on: %v", err)
	}
}

func TestTheReleasedProgramIsKeptInAndWaits(t *testing.T) {
	t.Parallel()
	p := launchCommand(t, exec.Command(releasedProgram(t), privateFolder(t)))
	version := regexp.MustCompile(`^1\.\d+\.\d+$`)
	if ready := p.wait(said{"kind": "ready", "device": false}); ready["built"].(float64) < 1.7e12 || !version.MatchString(ready["tailscale"].(string)) {
		t.Errorf("it says of itself %v", ready)
	}
	p.say(order{Kind: "prove", Home: t.TempDir()})
	for name, outcome := range p.wait(said{"kind": "proof"})["proof"].(map[string]any) {
		if outcome == "worked" {
			t.Errorf("%s worked", name)
		}
	}
	p.say(order{Kind: "resume"})
	p.wait(said{"kind": "state", "state": "signed-out"})
}
