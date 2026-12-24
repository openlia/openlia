import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  AuthSessionResponse,
  WorkspaceFile,
  WorkspaceFileMetadata,
  WorkspaceTreeEntry,
  WorkspaceWriteResponse,
} from "../shared/api";
import type {
  WorkspaceSchemaResolveResponse,
  WorkspaceSchemaTreeValidateResponse,
  WorkspaceSchemaValidateResponse,
} from "../shared/schemas";
import { App } from "./App";
import type { WorkspaceApi } from "./api";
import {
  findViolationSourceLine,
  SchemaValidationPanel,
} from "./features/documents/SchemaValidationPanel";

function createSchemaTestApi(overrides?: Partial<WorkspaceApi>): WorkspaceApi {
  const entries: WorkspaceTreeEntry[] = [
    { editable: true, kind: "file", path: "notes/plan.md" },
    { editable: true, kind: "file", path: "notes/unbound.md" },
    { editable: true, kind: "file", path: "notes/broken.md" },
    { editable: true, kind: "file", path: ".openlia/schemas.toml" },
    { editable: true, kind: "file", path: ".openlia/schemas/plan.yaml" },
  ];

  const skillEntries: WorkspaceTreeEntry[] = [
    { editable: true, kind: "file", path: "weather/SKILL.md", scope: "skills" },
  ];

  const agentEntries: WorkspaceTreeEntry[] = [
    {
      editable: true,
      kind: "file",
      path: "AGENTS.md",
      protected: true,
      scope: "agent",
    },
  ];

  const files: Record<string, WorkspaceFile> = {
    "notes/plan.md": {
      content:
        "---\nstatus: draft\n---\n\n# Weekly Plan\n\n## Overview\n\nDetails.\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: "notes/plan.md",
      revision: "rev-plan-1",
      schema: 1,
      size: 64,
    },
    "notes/unbound.md": {
      content: "# Unbound Note\n\nFreeform notes.\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: "notes/unbound.md",
      revision: "rev-unbound-1",
      schema: 1,
      size: 32,
    },
    "notes/broken.md": {
      content: "# Broken Config Doc\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: "notes/broken.md",
      revision: "rev-broken-1",
      schema: 1,
      size: 20,
    },
    ".openlia/schemas.toml": {
      content:
        'version = 1\n\n[schemas.plan]\nmatch = ["notes/plan.md"]\nschema = "schemas/plan.yaml"\n',
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: ".openlia/schemas.toml",
      revision: "rev-reg-1",
      schema: 1,
      size: 80,
    },
    ".openlia/schemas/plan.yaml": {
      content:
        "$schema: https://document-schema.org/draft/2026-06/schema\ndescription: Weekly plan\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: ".openlia/schemas/plan.yaml",
      revision: "rev-schema-1",
      schema: 1,
      size: 84,
    },
    "weather/SKILL.md": {
      content: "# Weather Skill\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: "weather/SKILL.md",
      revision: "rev-skill-1",
      schema: 1,
      scope: "skills",
      size: 16,
    },
    "AGENTS.md": {
      content: "# Agent Instructions\n",
      editable: true,
      modified_at: "2026-12-21T00:00:00.000Z",
      ok: true,
      path: "AGENTS.md",
      protected: true,
      revision: "rev-agents-1",
      schema: 1,
      scope: "agent",
      size: 21,
    },
  };

  const api: WorkspaceApi = {
    async loadSession(): Promise<AuthSessionResponse> {
      return {
        auth_provider: "none",
        auth_required: false,
        authenticated: true,
        schema: 1,
      };
    },
    async login() {
      return {
        authenticated: true,
        ok: true,
        schema: 1,
      };
    },
    async logout() {
      return { authenticated: false, ok: true, schema: 1 };
    },
    async loadTree(scope) {
      if (scope === "skills") {
        return {
          entries: skillEntries,
          ok: true,
          schema: 1,
          scope: "skills",
          truncated: false,
        };
      }
      if (scope === "agent") {
        return {
          entries: agentEntries,
          ok: true,
          schema: 1,
          scope: "agent",
          truncated: false,
        };
      }
      return {
        entries,
        ok: true,
        schema: 1,
        scope: "workspace",
        truncated: false,
      };
    },
    async loadFile(path) {
      const f = files[path];
      if (!f) throw new Error(`File not found: ${path}`);
      return { ...f };
    },
    async loadFileMetadata(path): Promise<WorkspaceFileMetadata> {
      const f = files[path];
      if (!f) throw new Error(`File not found: ${path}`);
      return {
        editable: f.editable,
        modified_at: f.modified_at,
        ok: true,
        path: f.path,
        protected: f.protected,
        revision: f.revision,
        schema: 1,
        scope: f.scope,
        size: f.size,
      };
    },
    async saveFile(path, content): Promise<WorkspaceWriteResponse> {
      const existing = files[path];
      const nextRev = `${existing?.revision ?? "rev"}-saved`;
      if (existing) {
        existing.content = content;
        existing.revision = nextRev;
      }
      return {
        editable: true,
        modified_at: "2026-12-21T01:00:00.000Z",
        ok: true,
        path,
        revision: nextRev,
        schema: 1,
        size: content.length,
      };
    },
    async createFile(input) {
      const content = input.content ?? "";
      return {
        editable: true,
        modified_at: "2026-12-21T01:00:00.000Z",
        ok: true,
        path: input.path,
        revision: "rev-new",
        schema: 1,
        size: content.length,
      };
    },
    async renameFile(path, newName) {
      return { new_path: newName, ok: true, old_path: path, schema: 1 };
    },
    async moveFile(sourcePath, destinationDir) {
      return {
        new_path: `${destinationDir}/${sourcePath}`,
        ok: true,
        old_path: sourcePath,
        schema: 1,
      };
    },
    async deleteFile(path) {
      return { deleted: true, ok: true, path, schema: 1 };
    },
    async deleteDirectory(path) {
      return { deleted: true, ok: true, path, schema: 1 };
    },
    async uploadFile(destinationPath, file) {
      return {
        editable: true,
        modified_at: "2026-12-21T01:00:00.000Z",
        ok: true,
        path: destinationPath,
        revision: "rev-up",
        schema: 1,
        size: file.size,
      };
    },
    rawUrl(path) {
      return `/api/workspace/raw?path=${encodeURIComponent(path)}`;
    },
    downloadUrl(path) {
      return `/api/workspace/download?path=${encodeURIComponent(path)}`;
    },
    async resolveSchema(path): Promise<WorkspaceSchemaResolveResponse> {
      if (path === "notes/plan.md") {
        return {
          schema_version: 1,
          ok: true,
          path,
          status: "bound",
          schema: {
            id: "plan",
            path: ".openlia/schemas/plan.yaml",
            registry: ".openlia/schemas.toml",
          },
        };
      }
      if (path === "notes/broken.md") {
        return {
          schema_version: 1,
          ok: true,
          path,
          status: "error",
          error: {
            code: "ambiguous_binding",
            message: 'Multiple schema bindings match "notes/broken.md": a, b.',
          },
        };
      }
      return { schema_version: 1, ok: true, path, status: "unbound" };
    },
    async validateDocumentSchema({
      path,
      content,
    }): Promise<WorkspaceSchemaValidateResponse> {
      const source = typeof content === "string" ? "buffer" : "saved";
      const body =
        typeof content === "string" ? content : (files[path]?.content ?? "");
      if (body.includes("## Overview")) {
        return {
          schema_version: 1,
          ok: true,
          path,
          status: "valid",
          source,
          schema: {
            id: "plan",
            path: ".openlia/schemas/plan.yaml",
            registry: ".openlia/schemas.toml",
          },
          violations: [],
        };
      }
      return {
        schema_version: 1,
        ok: true,
        path,
        status: "invalid",
        source,
        schema: {
          id: "plan",
          path: ".openlia/schemas/plan.yaml",
          registry: ".openlia/schemas.toml",
        },
        violations: [
          {
            keyword: "minContains",
            documentPath: "Weekly Plan",
            breadcrumb: ["Weekly Plan"],
            schemaPath: "/sections/0/sections/0/minContains",
            message: 'required section "Overview" is missing',
            hint: "Add a short weekly overview paragraph.",
          },
        ],
      };
    },
    async validateFolderSchemas(
      path,
    ): Promise<WorkspaceSchemaTreeValidateResponse> {
      return {
        schema_version: 1,
        ok: true,
        directory: path ?? "",
        status: "invalid",
        summary: {
          total: 3,
          valid: 1,
          invalid: 1,
          unbound: 1,
          error: 0,
        },
        truncated: false,
        results: [
          {
            path: "notes/plan.md",
            status: "valid",
            source: "saved",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
            violations: [],
          },
          {
            path: "notes/broken.md",
            status: "invalid",
            source: "saved",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
            violations: [
              {
                keyword: "required",
                documentPath: "frontmatter",
                breadcrumb: ["frontmatter"],
                schemaPath: "/frontmatter/required",
                message: '"status" is a required property',
              },
            ],
          },
          {
            path: "notes/unbound.md",
            status: "unbound",
            source: "saved",
            violations: [],
          },
        ],
      };
    },
    ...overrides,
  };

  return api;
}

describe("findViolationSourceLine", () => {
  it("locates frontmatter fields and nested Markdown headings while ignoring fenced code blocks", () => {
    const doc = [
      "---",
      'week_start: "2026-12-21"',
      "servings: four",
      "---",
      "",
      "# Weekly Menu",
      "",
      "```markdown",
      "## Summary",
      "```",
      "",
      "## Summary",
      "",
      "Body text.",
    ].join("\n");

    expect(
      findViolationSourceLine(doc, {
        keyword: "type",
        documentPath: "frontmatter.servings",
        breadcrumb: ["frontmatter", "servings"],
        schemaPath: "/frontmatter/properties/servings/type",
        message: "wrong type",
      }),
    ).toBe(3);

    expect(
      findViolationSourceLine(doc, {
        keyword: "minContains",
        documentPath: "Weekly Menu > Summary",
        breadcrumb: ["Weekly Menu", "Summary"],
        schemaPath: "/sections/0/sections/0/blocks/0/minContains",
        message: "missing block",
      }),
    ).toBe(12);
  });
});

describe("SchemaValidationPanel unit states", () => {
  it("renders validating, stale, invalid with hint + jump action, and configuration error states", () => {
    const onValidate = vi.fn();
    const onOpenSchema = vi.fn();
    const onNavigateToLine = vi.fn();

    const { rerender } = render(
      <SchemaValidationPanel
        draft={"---\nstatus: bad\n---\n\n# Plan\n"}
        onNavigateToLine={onNavigateToLine}
        onOpenSchema={onOpenSchema}
        onValidate={onValidate}
        resolveState={{
          status: "ready",
          result: {
            path: "notes/plan.md",
            status: "bound",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
          },
          error: "",
        }}
        validationState={{
          status: "validating",
          result: null,
          stale: false,
          error: "",
        }}
      />,
    );
    expect(screen.getByTestId("schema-status-validating")).toBeInTheDocument();

    rerender(
      <SchemaValidationPanel
        draft={"---\nstatus: bad\n---\n\n# Plan\n"}
        onNavigateToLine={onNavigateToLine}
        onOpenSchema={onOpenSchema}
        onValidate={onValidate}
        resolveState={{
          status: "ready",
          result: {
            path: "notes/plan.md",
            status: "bound",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
          },
          error: "",
        }}
        validationState={{
          status: "ready",
          result: {
            path: "notes/plan.md",
            status: "invalid",
            source: "buffer",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
            violations: [
              {
                keyword: "enum",
                documentPath: "frontmatter.status",
                breadcrumb: ["frontmatter", "status"],
                schemaPath: "/frontmatter/properties/status/enum",
                message: '"bad" is not allowed',
                hint: "Use draft or approved.",
              },
            ],
          },
          stale: false,
          error: "",
        }}
      />,
    );
    expect(screen.getByTestId("schema-status-invalid")).toBeInTheDocument();
    expect(screen.getByText("Unsaved draft")).toBeInTheDocument();
    expect(screen.getByText('"bad" is not allowed')).toBeInTheDocument();
    expect(screen.getByText(/Use draft or approved\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Line 2/i }));
    expect(onNavigateToLine).toHaveBeenCalledWith(2);

    rerender(
      <SchemaValidationPanel
        draft={"---\nstatus: draft\n---\n\n# Plan\n"}
        onNavigateToLine={onNavigateToLine}
        onOpenSchema={onOpenSchema}
        onValidate={onValidate}
        resolveState={{
          status: "ready",
          result: {
            path: "notes/plan.md",
            status: "bound",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
          },
          error: "",
        }}
        validationState={{
          status: "ready",
          result: {
            path: "notes/plan.md",
            status: "valid",
            source: "saved",
            schema: {
              id: "plan",
              path: ".openlia/schemas/plan.yaml",
              registry: ".openlia/schemas.toml",
            },
            violations: [],
          },
          stale: true,
          error: "",
        }}
      />,
    );
    expect(screen.getByTestId("schema-status-stale")).toBeInTheDocument();
  });
});

describe("Workspace UI Schema Integration", () => {
  it("resolves schemas, validates manually, opens schema file, and runs folder validation", async () => {
    window.history.replaceState(null, "", "/");
    const validateSpy = vi.fn();
    const baseApi = createSchemaTestApi();
    const api = createSchemaTestApi({
      validateDocumentSchema: async (input) => {
        validateSpy(input);
        const fn = baseApi.validateDocumentSchema;
        if (!fn) throw new Error("validateDocumentSchema missing");
        return fn(input);
      },
    });

    render(<App api={api} />);

    // 1. Expand notes folder and open bound document notes/plan.md -> Not validated + schema link
    await waitFor(() => {
      expect(screen.getByText("notes")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("notes"));
    await waitFor(() => {
      expect(screen.getByText("plan.md")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("plan.md"));

    await waitFor(() => {
      expect(
        screen.getByTestId("schema-status-not-validated"),
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId("schema-open-link")).toHaveTextContent(
      "Schema: plan",
    );

    // 2. Click Validate -> Valid (Saved)
    fireEvent.click(screen.getByTestId("schema-validate-button"));
    await waitFor(() => {
      expect(screen.getByTestId("schema-status-valid")).toBeInTheDocument();
    });
    expect(screen.getByTestId("schema-validation-source")).toHaveTextContent(
      "Saved",
    );
    expect(validateSpy).toHaveBeenCalledWith({ path: "notes/plan.md" });

    // 3. Click schema link -> opens .openlia/schemas/plan.yaml
    fireEvent.click(screen.getByTestId("schema-open-link"));
    await waitFor(() => {
      expect(
        screen.getAllByText(".openlia/schemas/plan.yaml").length,
      ).toBeGreaterThan(0);
    });

    // 4. Open unbound document -> No schema
    fireEvent.click(screen.getByText("unbound.md"));
    await waitFor(() => {
      expect(screen.getByTestId("schema-status-unbound")).toBeInTheDocument();
    });

    // 5. Open document with configuration error -> Schema error with message
    fireEvent.click(screen.getByText("broken.md"));
    await waitFor(() => {
      expect(screen.getByTestId("schema-status-error")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Multiple schema bindings match/),
    ).toBeInTheDocument();

    // 6. Trigger folder validation from the notes folder in Workspace scope
    const folderValidateBtn = screen.getByTestId("validate-folder-notes");
    fireEvent.click(folderValidateBtn);

    const modal = await screen.findByTestId("folder-validation-modal");
    expect(
      within(modal).getByTestId("folder-validation-valid-count"),
    ).toHaveTextContent("1");
    expect(
      within(modal).getByTestId("folder-validation-invalid-count"),
    ).toHaveTextContent("1");
    expect(
      within(modal).getByTestId("folder-validation-unbound-count"),
    ).toHaveTextContent("1");

    // Clicking a document in the folder validation modal opens it
    fireEvent.click(
      within(modal).getByRole("button", { name: "notes/plan.md" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByTestId("folder-validation-modal"),
      ).not.toBeInTheDocument();
    });

    // 7. Switching to Skills scope hides folder validation and schema panel
    const skillsTab = screen.getAllByTestId("scope-tab-skills")[0];
    if (!skillsTab) throw new Error("skills tab not found");
    fireEvent.click(skillsTab);
    await waitFor(() => {
      expect(
        screen.queryByTestId("validate-folder-weather"),
      ).not.toBeInTheDocument();
    });
  });

  it("displays invalid diagnostics and allows non-blocking save with post-save automatic validation", async () => {
    window.history.replaceState(null, "", "/");
    const saveSpy = vi.fn();
    const validateSpy = vi.fn();
    const baseApi = createSchemaTestApi();
    const invalidContent = "---\nstatus: draft\n---\n\n# Weekly Plan\n";

    const api = createSchemaTestApi({
      loadFile: async (path, scope) => {
        const f = await baseApi.loadFile(path, scope);
        if (path === "notes/plan.md") {
          return { ...f, content: invalidContent };
        }
        return f;
      },
      saveFile: async (path, content, rev, scope) => {
        saveSpy(path, content);
        return baseApi.saveFile(path, content, rev, scope);
      },
      validateDocumentSchema: async (input) => {
        validateSpy(input);
        const fn = baseApi.validateDocumentSchema;
        if (!fn) throw new Error("validateDocumentSchema missing");
        return fn({
          path: input.path,
          content: input.content ?? invalidContent,
        });
      },
    });

    render(<App api={api} />);
    await waitFor(() => {
      expect(screen.getByText("notes")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("notes"));
    await waitFor(() => {
      expect(screen.getByText("plan.md")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("plan.md"));

    await waitFor(() => {
      expect(
        screen.getByTestId("schema-status-not-validated"),
      ).toBeInTheDocument();
    });

    // Manual validate shows invalid state and guidance
    fireEvent.click(screen.getByTestId("schema-validate-button"));
    await waitFor(() => {
      expect(screen.getByTestId("schema-status-invalid")).toBeInTheDocument();
    });
    expect(
      screen.getByText('required section "Overview" is missing'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Add a short weekly overview paragraph\./),
    ).toBeInTheDocument();
  });
});
