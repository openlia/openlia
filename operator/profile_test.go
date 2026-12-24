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
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.HasPrefix(text, "# Custom Agents\n") {
		t.Fatalf("existing user AGENTS.md content was not preserved: %q", text)
	}
	if strings.Count(text, documentContractsBlockStart) != 1 || !strings.Contains(text, "openlia-schema validate <path> --json") {
		t.Fatalf("expected managed document contracts block to be reconciled into AGENTS.md:\n%s", text)
	}
	// Repeated Sync must remain strictly idempotent.
	if _, err := p.Sync(); err != nil {
		t.Fatal(err)
	}
	second, err := os.ReadFile(agentsPath)
	if err != nil || string(second) != text {
		t.Fatalf("repeated Sync altered AGENTS.md:\nfirst:\n%s\nsecond:\n%s\nerr=%v", text, second, err)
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

func TestRenderDocumentContractsBlockReplacesInPlaceAndRejectsMalformedMarkers(t *testing.T) {
	initial := "# Agents\n\nCustom user header.\n\n" + documentContractsBlockStart + "\noutdated contract guidance\n" + documentContractsBlockEnd + "\n\nCustom footer.\n"
	updated, err := renderDocumentContractsBlock([]byte(initial))
	if err != nil {
		t.Fatal(err)
	}
	text := string(updated)
	if strings.Count(text, documentContractsBlockStart) != 1 || strings.Contains(text, "outdated contract guidance") {
		t.Fatalf("expected managed document contracts block to be replaced cleanly:\n%s", text)
	}
	if !strings.Contains(text, "openlia-schema resolve <path> --json") ||
		!strings.Contains(text, "openlia://skills/workspace-schemas/SKILL.md") ||
		!strings.Contains(text, "openlia-schema doctor <folder> --json") ||
		!strings.Contains(text, "openlia-schema validate --recursive <folder> --json") ||
		!strings.Contains(text, "Custom user header.") ||
		!strings.Contains(text, "Custom footer.") {
		t.Fatalf("expected updated guidance and preserved user sections:\n%s", text)
	}

	if _, err := renderDocumentContractsBlock([]byte(documentContractsBlockStart + "\nmissing end\n")); err == nil {
		t.Fatal("expected error for incomplete managed document contracts block")
	}
	if _, err := renderDocumentContractsBlock([]byte(documentContractsBlockStart + "\n" + documentContractsBlockStart + "\n" + documentContractsBlockEnd + "\n")); err == nil {
		t.Fatal("expected error for duplicate managed document contracts blocks")
	}
}

func TestProfileSyncPreservesWorkspaceSchemas(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):       "# Soul\n",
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
	schemaRegistry := filepath.Join(config.DataRoot, "workspace", "notes", ".openlia", "schemas.toml")
	schemaFile := filepath.Join(config.DataRoot, "workspace", "notes", ".openlia", "schemas", "note.yaml")
	if err := os.MkdirAll(filepath.Dir(schemaFile), 0o700); err != nil {
		t.Fatal(err)
	}
	wantRegistry := "version = 1\n\n[schemas.note]\nmatch = [\"*.md\"]\nschema = \"schemas/note.yaml\"\n"
	wantSchema := "$schema: https://document-schema.org/draft/2026-06/schema\n"
	if err := os.WriteFile(schemaRegistry, []byte(wantRegistry), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(schemaFile, []byte(wantSchema), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	gotRegistry, err := os.ReadFile(schemaRegistry)
	if err != nil || string(gotRegistry) != wantRegistry {
		t.Fatalf("schemas.toml not preserved: got %q, err=%v", gotRegistry, err)
	}
	gotSchema, err := os.ReadFile(schemaFile)
	if err != nil || string(gotSchema) != wantSchema {
		t.Fatalf("schema yaml not preserved: got %q, err=%v", gotSchema, err)
	}
}

func TestProfileSyncSeedsAndPreservesWorkspaceSchemasSkill(t *testing.T) {
	repo := t.TempDir()
	runtime := filepath.Join(t.TempDir(), "runtime")
	for path, contents := range map[string]string{
		filepath.Join(repo, "profile", "SOUL.md"):                                                  "# Soul\n",
		filepath.Join(repo, "profile", "AGENTS.md"):                                                "# Agents\n",
		filepath.Join(repo, "profile", "skills", "workspace-schemas", "SKILL.md"):                  "# Workspace Schemas Skill\n",
		filepath.Join(repo, "profile", "skills", "workspace-schemas", "references", "examples.md"): "# Examples\n",
		filepath.Join(repo, "release", "manifest.json"):                                            `{"openlia":"test"}`,
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	config := testConfig(repo, runtime)
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}

	skillPath := filepath.Join(config.DataRoot, "skills", "workspace-schemas", "SKILL.md")
	examplesPath := filepath.Join(config.DataRoot, "skills", "workspace-schemas", "references", "examples.md")
	if got, err := os.ReadFile(skillPath); err != nil || string(got) != "# Workspace Schemas Skill\n" {
		t.Fatalf("expected workspace-schemas SKILL.md to be seeded: got %q, err=%v", got, err)
	}
	if got, err := os.ReadFile(examplesPath); err != nil || string(got) != "# Examples\n" {
		t.Fatalf("expected workspace-schemas examples.md to be seeded: got %q, err=%v", got, err)
	}

	// User edits to seeded skill must survive subsequent syncs.
	customSkill := "# Custom Workspace Schemas Skill\n"
	if err := os.WriteFile(skillPath, []byte(customSkill), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewProfileOperator(config).Sync(); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(skillPath); err != nil || string(got) != customSkill {
		t.Fatalf("expected user edits to workspace-schemas SKILL.md to be preserved: got %q, err=%v", got, err)
	}
}
