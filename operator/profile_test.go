package operator

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProfileSyncSeedsAndPreservesInstructionFiles(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):       "# Soul\n\n" + outputLanguageBlockStart + "\nUse `en` as the default language.\n" + outputLanguageBlockEnd + "\n",
		filepath.Join(repo, "profile", "AGENTS.md"):     "# Agents\n",
		filepath.Join(repo, "release", "manifest.json"): `{"openlia":"test"}`,
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	config := testConfig(repo, runtime)
	p := NewProfileOperator(config)
	p.Now = func() time.Time { return time.Date(2026, 9, 20, 0, 0, 0, 0, time.UTC) }
	if _, err := p.Sync(); err != nil {
		t.Fatal(err)
	}
	agentsPath := filepath.Join(config.DataRoot, "AGENTS.md")
	if err := os.WriteFile(agentsPath, []byte("# Custom Agents\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Sync(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(agentsPath)
	if err != nil || string(data) != "# Custom Agents\n" {
		t.Fatalf("existing AGENTS.md was overwritten: %q, err=%v", data, err)
	}
}

func TestProfileSyncRendersFallbackProvidersAndRuntimeSettings(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):   "soul\n",
		filepath.Join(repo, "profile", "AGENTS.md"): "agents\n",
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	config := testConfig(repo, runtime)
	config.Provider = "copilot"
	config.Model = "gpt-5.6-luna"
	config.FallbackProviders = []FallbackProviderConfig{
		{Provider: "custom", Model: "gateway-model", BaseURL: "http://locho-laptop:11434/v1", KeyEnv: "OPENAI_GATEWAY_API_KEY"},
		{Provider: "openai-api", Model: "official-model"},
	}
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(config.DataRoot, "config.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, want := range []string{
		"provider: \"copilot\"",
		"default: \"gpt-5.6-luna\"",
		"enabled: true",
		"command: \"/usr/local/bin/openlia-secret-source\"",
		"base_url: \"http://locho-laptop:11434/v1\"",
		"key_env: \"OPENAI_GATEWAY_API_KEY\"",
		"provider: \"openai-api\"",
		"model: \"official-model\"",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("config.yaml missing %q:\n%s", want, text)
		}
	}
}

func TestRenderFallbackBlockReplacesInlineAndStaleFallbackDeclarations(t *testing.T) {
	providers := []FallbackProviderConfig{{Provider: "custom", Model: "gateway-model"}}
	for _, data := range [][]byte{
		[]byte("fallback_providers: []\nmodel:\n  provider: copilot\n" + fallbackBlockStart + "\nfallback_providers: []\n" + fallbackBlockEnd + "\n"),
		[]byte("fallback_providers:\n  - provider: stale\n" + fallbackBlockStart + "\nfallback_providers: []\n" + fallbackBlockEnd + "\n"),
	} {
		updated, err := renderFallbackBlock(data, providers)
		if err != nil {
			t.Fatal(err)
		}
		text := string(updated)
		if strings.Count(text, "fallback_providers:") != 1 {
			t.Fatalf("expected one fallback_providers declaration, got:\n%s", text)
		}
		if !strings.Contains(text, fallbackBlockStart) || !strings.Contains(text, fallbackBlockEnd) || !strings.Contains(text, "provider: \"custom\"\n    model: \"gateway-model\"") {
			t.Fatalf("fallback providers or managed markers were not rendered:\n%s", text)
		}
	}
}

func TestProfileSyncUpdatesManagedOutputLanguage(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):       "# Soul\n\nProfile guidance.\n\n" + outputLanguageBlockStart + "\nUse `en` as the default language.\n" + outputLanguageBlockEnd + "\n",
		filepath.Join(repo, "profile", "AGENTS.md"):     "agents\n",
		filepath.Join(repo, "release", "manifest.json"): `{"openlia":"test"}`,
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	config := testConfig(repo, runtime)
	config.OutputLanguage = "en"
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	soulPath := filepath.Join(config.DataRoot, "SOUL.md")
	data, err := os.ReadFile(soulPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "Use `en` as the default language") {
		t.Fatalf("default output language was not rendered:\n%s", data)
	}

	config.OutputLanguage = "vi"
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(soulPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "Use `vi` as the default language") || strings.Contains(string(data), "Use `en` as the default language") {
		t.Fatalf("updated output language was not rendered:\n%s", data)
	}

	if err := os.WriteFile(soulPath, append([]byte("custom guidance\n"), data...), 0o600); err != nil {
		t.Fatal(err)
	}
	config.OutputLanguage = "en"
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(soulPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "custom guidance") || !strings.Contains(string(data), "Use `en` as the default language") {
		t.Fatalf("custom guidance or updated language was lost:\n%s", data)
	}
}

func TestProfileSyncAddsManagedWorkspaceLinksWhenWorkspaceUIEnabled(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):                                "# Soul\n",
		filepath.Join(repo, "profile", "AGENTS.md"):                              "# Legacy Agents\n\n- Keep workspace writes safe.\n",
		filepath.Join(repo, "profile", "skills", "openui-authoring", "SKILL.md"): "# OpenUI Skill\n",
		filepath.Join(repo, "release", "manifest.json"):                          `{"openlia":"test"}`,
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	config := testConfig(repo, runtime)
	config.LochoHostEnabled = true
	config.LochoHostRoot = filepath.Join(config.RuntimeRoot, "locho-host")
	config.LochoHostConfig = filepath.Join(config.LochoHostRoot, "locho.toml")
	config.LochoHostStateRoot = filepath.Join(config.LochoHostRoot, "state")
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	agentsPath := filepath.Join(config.DataRoot, "AGENTS.md")
	data, err := os.ReadFile(agentsPath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, "# Legacy Agents") || !strings.Contains(text, workspaceLinksBlockStart) || !strings.Contains(text, "openlia://workspace/<path>") || !strings.Contains(text, "openlia://skills/<path>") {
		t.Fatalf("expected managed workspace links block in AGENTS.md:\n%s", text)
	}
	if !strings.Contains(text, workspaceMarkdownBlockStart) || !strings.Contains(text, "remark-gfm") || !strings.Contains(text, "`<br>`") {
		t.Fatalf("expected managed workspace markdown block in AGENTS.md:\n%s", text)
	}
	if !strings.Contains(text, openuiBlockStart) || !strings.Contains(text, "CalendarMonth(") || !strings.Contains(text, "ChartBar(") {
		t.Fatalf("expected managed OpenUI block in AGENTS.md:\n%s", text)
	}
	soulData, err := os.ReadFile(filepath.Join(config.DataRoot, "SOUL.md"))
	if err != nil {
		t.Fatal(err)
	}
	soulText := string(soulData)
	if !strings.Contains(soulText, "# Soul") || !strings.Contains(soulText, workspaceLinksBlockStart) || !strings.Contains(soulText, "openlia://workspace/<path>") || !strings.Contains(soulText, "openlia://skills/<path>") {
		t.Fatalf("expected managed workspace links block in SOUL.md:\n%s", soulText)
	}
	skillData, err := os.ReadFile(filepath.Join(config.DataRoot, "skills", "openui-authoring", "SKILL.md"))
	if err != nil || string(skillData) != "# OpenUI Skill\n" {
		t.Fatalf("expected bundled openui-authoring skill to be seeded: %q, err=%v", skillData, err)
	}
}

func TestRenderWorkspaceMarkdownBlockReplacesInPlaceAndRejectsMalformedMarkers(t *testing.T) {
	initial := "# Agents\n\n" + workspaceMarkdownBlockStart + "\nold rule\n" + workspaceMarkdownBlockEnd + "\n\nCustom footer.\n"
	updated, err := renderWorkspaceMarkdownBlock([]byte(initial))
	if err != nil {
		t.Fatal(err)
	}
	text := string(updated)
	if strings.Count(text, workspaceMarkdownBlockStart) != 1 || strings.Contains(text, "old rule") {
		t.Fatalf("expected managed workspace markdown block to be replaced cleanly:\n%s", text)
	}
	if !strings.Contains(text, "remark-gfm") || !strings.Contains(text, "Custom footer.") {
		t.Fatalf("expected updated guidance and preserved footer:\n%s", text)
	}

	if _, err := renderWorkspaceMarkdownBlock([]byte(workspaceMarkdownBlockStart + "\nmissing end\n")); err == nil {
		t.Fatal("expected error for incomplete managed workspace markdown block")
	}
	if _, err := renderWorkspaceMarkdownBlock([]byte(workspaceMarkdownBlockStart + "\n" + workspaceMarkdownBlockStart + "\n" + workspaceMarkdownBlockEnd + "\n")); err == nil {
		t.Fatal("expected error for duplicate managed workspace markdown blocks")
	}
}
