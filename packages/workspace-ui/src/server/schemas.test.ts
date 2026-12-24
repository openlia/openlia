import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  SchemaDoctorResult,
  SchemaListResult,
  SchemaResolveResult,
  SchemaTreeValidationResult,
  SchemaValidationResult,
} from "../shared/schemas";
import { createWorkspaceHandler } from "./app";
import { parseSchemaRegistryToml } from "./schemas/registry";
import { resolveSchemaForDocument } from "./schemas/resolver";
import { SchemaService } from "./schemas/service";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const CLI_ENTRYPOINT = resolve(
  import.meta.dir,
  "../../scripts/openlia-schema.ts",
);
const EXAMPLE_PROJECT_ROOT = join(
  REPO_ROOT,
  "examples/workspace-schemas/family-menu-plan",
);

function findSchematterBinary(): string | null {
  const envBin = process.env.OPENLIA_SCHEMATTER_BINARY?.trim();
  if (envBin && existsSync(envBin)) return envBin;

  const localArtifact = join(
    REPO_ROOT,
    ".artifacts/schematter/0.2.0/bin/schematter",
  );
  if (existsSync(localArtifact)) return localArtifact;

  const which = Bun.which("schematter");
  if (which) return which;

  return null;
}

const SCHEMATTER_BIN = findSchematterBinary();

const SIMPLE_NOTE_SCHEMA = `$schema: https://document-schema.org/draft/2026-06/schema
description: Structured note contract

frontmatter:
  type: object
  required:
    - title
    - published_date
    - updated_at
    - count
  additionalProperties: false
  properties:
    title:
      type: string
      minLength: 1
    published_date:
      type: string
      format: date
      description: ISO date (YYYY-MM-DD)
    updated_at:
      type: string
      format: date-time
      description: ISO date-time (RFC 3339)
    count:
      type: integer
      minimum: 1
      description: Positive integer count

maxDepth: 2

sections:
  - header:
      minLength: 1
    minContains: 1
    maxContains: 1
    description: Top-level title
    sections:
      - header:
          const: "Summary"
        minContains: 1
        maxContains: 1
        description: Required summary section
        blocks:
          - type: paragraph
            minContains: 1
      - header:
          const: "Optional Notes"
        minContains: 0
        maxContains: 1
        description: Optional trailing notes
        blocks:
          - type: paragraph
            minContains: 1
    additionalSections: false

additionalSections: false
`;

function writeProjectFile(
  root: string,
  relativePath: string,
  content: string,
): void {
  const abs = join(root, relativePath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

describe("Workspace Schemas — Registry Parsing", () => {
  test("parses valid version 1 registry and sorts bindings deterministically", () => {
    const parsed = parseSchemaRegistryToml(`
version = 1

[schemas.zeta]
match = ["zeta/*.md"]
schema = "schemas/zeta.yaml"

[schemas.alpha]
match = ["./alpha.md", "docs/**/*.md"]
schema = "./schemas/alpha.yaml"
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.registry.version).toBe(1);
    expect(parsed.registry.bindings.map((b) => b.id)).toEqual([
      "alpha",
      "zeta",
    ]);
    expect(parsed.registry.bindings[0]?.match).toEqual([
      "alpha.md",
      "docs/**/*.md",
    ]);
    expect(parsed.registry.bindings[0]?.schema).toBe("schemas/alpha.yaml");
  });

  test("rejects unsupported registry versions", () => {
    const parsed = parseSchemaRegistryToml(`
version = 2

[schemas.note]
match = ["*.md"]
schema = "schemas/note.yaml"
`);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.code).toBe("unsupported_registry_version");
  });

  test("rejects unknown top-level keys, unknown binding keys, and malformed TOML", () => {
    const unknownTop = parseSchemaRegistryToml(`
version = 1
extra = true
[schemas.note]
match = ["*.md"]
schema = "schemas/note.yaml"
`);
    expect(unknownTop.ok).toBe(false);
    if (!unknownTop.ok) expect(unknownTop.error.code).toBe("invalid_registry");

    const unknownBindingKey = parseSchemaRegistryToml(`
version = 1
[schemas.note]
match = ["*.md"]
schema = "schemas/note.yaml"
description = "not in v1 schema"
`);
    expect(unknownBindingKey.ok).toBe(false);
    if (!unknownBindingKey.ok) {
      expect(unknownBindingKey.error.code).toBe("invalid_registry");
    }

    const brokenToml = parseSchemaRegistryToml("version = [broken");
    expect(brokenToml.ok).toBe(false);
    if (!brokenToml.ok) expect(brokenToml.error.code).toBe("invalid_registry");
  });

  test("rejects traversal globs and schema paths escaping .openlia/", () => {
    const badGlob = parseSchemaRegistryToml(`
version = 1
[schemas.note]
match = ["../outside/*.md"]
schema = "schemas/note.yaml"
`);
    expect(badGlob.ok).toBe(false);

    const badSchemaPath = parseSchemaRegistryToml(`
version = 1
[schemas.note]
match = ["*.md"]
schema = "../../secret.yaml"
`);
    expect(badSchemaPath.ok).toBe(false);

    const absSchemaPath = parseSchemaRegistryToml(`
version = 1
[schemas.note]
match = ["*.md"]
schema = "/etc/passwd"
`);
    expect(absSchemaPath.ok).toBe(false);
  });
});

describe("Workspace Schemas — Resolver, Precedence & Security Boundaries", () => {
  let root: string;
  let outsideRoot: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "openlia-schema-ws-"));
    outsideRoot = mkdtempSync(join(tmpdir(), "openlia-schema-out-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  });

  test("matches exact filenames, wildcards, recursive globs, spaces, and Unicode paths", () => {
    writeProjectFile(
      root,
      "proj/.openlia/schemas.toml",
      `
version = 1

[schemas.exact]
match = ["hồ-sơ gia đình.md"]
schema = "schemas/exact.yaml"

[schemas.wildcard]
match = ["thuc-don-tuan-*.md"]
schema = "schemas/weekly.yaml"

[schemas.recursive]
match = ["recipes/**/*.md"]
schema = "schemas/recipe.yaml"
`,
    );
    writeProjectFile(
      root,
      "proj/.openlia/schemas/exact.yaml",
      SIMPLE_NOTE_SCHEMA,
    );
    writeProjectFile(
      root,
      "proj/.openlia/schemas/weekly.yaml",
      SIMPLE_NOTE_SCHEMA,
    );
    writeProjectFile(
      root,
      "proj/.openlia/schemas/recipe.yaml",
      SIMPLE_NOTE_SCHEMA,
    );

    const exact = resolveSchemaForDocument(root, "proj/hồ-sơ gia đình.md");
    expect(exact.result.status).toBe("bound");
    expect(exact.result.schema?.id).toBe("exact");

    const wildcard = resolveSchemaForDocument(
      root,
      "proj/thuc-don-tuan-2026-12-21.md",
    );
    expect(wildcard.result.status).toBe("bound");
    expect(wildcard.result.schema?.id).toBe("wildcard");

    const nested = resolveSchemaForDocument(
      root,
      "proj/recipes/soups/phở bò đặc biệt.md",
    );
    expect(nested.result.status).toBe("bound");
    expect(nested.result.schema?.id).toBe("recursive");

    // Prospective (not-yet-created) document resolves deterministically
    const prospective = resolveSchemaForDocument(
      root,
      "proj/recipes/new-folder/bun-cha.md",
    );
    expect(prospective.result.status).toBe("bound");
    expect(prospective.result.schema?.id).toBe("recursive");
    expect(prospective.result.schema?.path).toBe(
      "proj/.openlia/schemas/recipe.yaml",
    );

    // Unbound document
    const unbound = resolveSchemaForDocument(root, "proj/README.md");
    expect(unbound.result.status).toBe("unbound");

    // Documents inside .openlia/ are never bound
    const internalDoc = resolveSchemaForDocument(
      root,
      "proj/.openlia/notes.md",
    );
    expect(internalDoc.result.status).toBe("unbound");
  });

  test("enforces nearest-registry precedence without merging parent bindings", () => {
    writeProjectFile(
      root,
      ".openlia/schemas.toml",
      `
version = 1
[schemas.root-catchall]
match = ["**/*.md"]
schema = "schemas/root.yaml"
`,
    );
    writeProjectFile(root, ".openlia/schemas/root.yaml", SIMPLE_NOTE_SCHEMA);

    writeProjectFile(
      root,
      "nested/.openlia/schemas.toml",
      `
version = 1
[schemas.child-only]
match = ["spec-*.md"]
schema = "schemas/child.yaml"
`,
    );
    writeProjectFile(
      root,
      "nested/.openlia/schemas/child.yaml",
      SIMPLE_NOTE_SCHEMA,
    );

    const matchedChild = resolveSchemaForDocument(root, "nested/spec-1.md");
    expect(matchedChild.result.status).toBe("bound");
    expect(matchedChild.result.schema?.id).toBe("child-only");
    expect(matchedChild.result.schema?.registry).toBe(
      "nested/.openlia/schemas.toml",
    );

    // Does NOT fall back to parent registry when nearest registry doesn't match
    const unmatchedChild = resolveSchemaForDocument(root, "nested/other.md");
    expect(unmatchedChild.result.status).toBe("unbound");

    // Outside nested/, root registry still governs
    const matchedRoot = resolveSchemaForDocument(root, "top-level.md");
    expect(matchedRoot.result.status).toBe("bound");
    expect(matchedRoot.result.schema?.id).toBe("root-catchall");
  });

  test("reports ambiguous bindings and missing schema files explicitly", () => {
    writeProjectFile(
      root,
      "ambig/.openlia/schemas.toml",
      `
version = 1
[schemas.a]
match = ["report-*.md"]
schema = "schemas/a.yaml"

[schemas.b]
match = ["*.md"]
schema = "schemas/b.yaml"
`,
    );
    writeProjectFile(root, "ambig/.openlia/schemas/a.yaml", SIMPLE_NOTE_SCHEMA);
    writeProjectFile(root, "ambig/.openlia/schemas/b.yaml", SIMPLE_NOTE_SCHEMA);

    const ambig = resolveSchemaForDocument(root, "ambig/report-1.md");
    expect(ambig.result.status).toBe("error");
    expect(ambig.result.error?.code).toBe("ambiguous_binding");

    writeProjectFile(
      root,
      "missing/.openlia/schemas.toml",
      `
version = 1
[schemas.broken]
match = ["*.md"]
schema = "schemas/does-not-exist.yaml"
`,
    );
    const missing = resolveSchemaForDocument(root, "missing/doc.md");
    expect(missing.result.status).toBe("error");
    expect(missing.result.error?.code).toBe("missing_schema");
  });

  test("enforces workspace boundary, path traversal, protected dirs, and symlink escape checks", () => {
    writeProjectFile(outsideRoot, "secret.yaml", SIMPLE_NOTE_SCHEMA);
    writeProjectFile(outsideRoot, "secret.md", "# Outside\n");
    writeProjectFile(
      outsideRoot,
      "schemas.toml",
      `version = 1\n[schemas.x]\nmatch = ["*.md"]\nschema = "schemas/x.yaml"\n`,
    );

    // Path traversal
    const traversal = resolveSchemaForDocument(root, "../outside.md");
    expect(traversal.result.status).toBe("error");
    expect(traversal.result.error?.code).toBe("invalid_path");

    const absEscape = resolveSchemaForDocument(root, "/etc/passwd", {
      allowAbsolute: true,
    });
    expect(absEscape.result.status).toBe("error");
    expect(absEscape.result.error?.code).toBe("invalid_path");

    // Protected directory
    const gitDoc = resolveSchemaForDocument(root, ".git/README.md");
    expect(gitDoc.result.status).toBe("error");
    expect(gitDoc.result.error?.code).toBe("forbidden_path");

    // Symlinked document
    symlinkSync(join(outsideRoot, "secret.md"), join(root, "linked.md"));
    const linkedDoc = resolveSchemaForDocument(root, "linked.md");
    expect(linkedDoc.result.status).toBe("error");
    expect(linkedDoc.result.error?.code).toBe("symlink_forbidden");

    // Symlinked schema file inside .openlia/schemas/
    writeProjectFile(
      root,
      "sym-schema/.openlia/schemas.toml",
      `version = 1\n[schemas.x]\nmatch = ["*.md"]\nschema = "schemas/x.yaml"\n`,
    );
    mkdirSync(join(root, "sym-schema/.openlia/schemas"), { recursive: true });
    symlinkSync(
      join(outsideRoot, "secret.yaml"),
      join(root, "sym-schema/.openlia/schemas/x.yaml"),
    );
    const linkedSchema = resolveSchemaForDocument(root, "sym-schema/doc.md");
    expect(linkedSchema.result.status).toBe("error");
    expect(linkedSchema.result.error?.code).toBe("symlink_forbidden");

    // Symlinked schemas.toml
    mkdirSync(join(root, "sym-reg/.openlia"), { recursive: true });
    symlinkSync(
      join(outsideRoot, "schemas.toml"),
      join(root, "sym-reg/.openlia/schemas.toml"),
    );
    const linkedReg = resolveSchemaForDocument(root, "sym-reg/doc.md");
    expect(linkedReg.result.status).toBe("error");
    expect(linkedReg.result.error?.code).toBe("symlink_forbidden");

    // Symlinked .openlia directory
    mkdirSync(join(root, "sym-dir"), { recursive: true });
    symlinkSync(outsideRoot, join(root, "sym-dir/.openlia"));
    const linkedDir = resolveSchemaForDocument(root, "sym-dir/doc.md");
    expect(linkedDir.result.status).toBe("error");
    expect(linkedDir.result.error?.code).toBe("symlink_forbidden");
  });

  test("reports validator_unavailable and validator_timeout cleanly", async () => {
    writeProjectFile(
      root,
      ".openlia/schemas.toml",
      `version = 1\n[schemas.note]\nmatch = ["*.md"]\nschema = "schemas/note.yaml"\n`,
    );
    writeProjectFile(root, ".openlia/schemas/note.yaml", SIMPLE_NOTE_SCHEMA);
    writeProjectFile(root, "doc.md", "# Doc\n");

    const missingBinService = new SchemaService({
      workspaceRoot: root,
      schematterBinary: join(root, "does-not-exist-schematter"),
    });
    const missingRes = await missingBinService.validateDocument("doc.md");
    expect(missingRes.status).toBe("error");
    expect(missingRes.error?.code).toBe("validator_unavailable");

    const slowScript = join(outsideRoot, "slow-schematter.sh");
    writeFileSync(slowScript, "#!/bin/sh\nexec sleep 5\n", "utf8");
    chmodSync(slowScript, 0o755);

    const timeoutService = new SchemaService({
      workspaceRoot: root,
      schematterBinary: slowScript,
      timeoutMs: 150,
    });
    const timeoutRes = await timeoutService.validateDocument("doc.md");
    expect(timeoutRes.status).toBe("error");
    expect(timeoutRes.error?.code).toBe("validator_timeout");
  });
});

describe("Workspace Schemas — Real schematter v0.2.0 Integration & Security", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "openlia-schema-int-"));
    writeProjectFile(
      root,
      ".openlia/schemas.toml",
      `version = 1\n[schemas.note]\nmatch = ["notes/*.md"]\nschema = "schemas/note.yaml"\n`,
    );
    writeProjectFile(root, ".openlia/schemas/note.yaml", SIMPLE_NOTE_SCHEMA);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("schematter binary availability", () => {
    if (process.env.OPENLIA_REQUIRE_SCHEMATTER === "1") {
      expect(SCHEMATTER_BIN).not.toBeNull();
    } else {
      expect(SCHEMATTER_BIN === null || existsSync(SCHEMATTER_BIN)).toBe(true);
    }
  });

  test.skipIf(!SCHEMATTER_BIN)(
    "validates valid document with optional section omitted and included",
    async () => {
      if (!SCHEMATTER_BIN) return;
      const service = new SchemaService({
        workspaceRoot: root,
        schematterBinary: SCHEMATTER_BIN,
      });

      writeProjectFile(
        root,
        "notes/valid-minimal.md",
        `---
title: Release Readiness
published_date: 2026-12-21
updated_at: 2026-12-21T08:30:00Z
count: 3
---

# Release Readiness

## Summary

All checks passed offline.
`,
      );

      const resMinimal = await service.validateDocument(
        "notes/valid-minimal.md",
      );
      expect(resMinimal.status).toBe("valid");
      expect(resMinimal.violations).toEqual([]);
      expect(resMinimal.schema).toEqual({
        id: "note",
        path: ".openlia/schemas/note.yaml",
        registry: ".openlia/schemas.toml",
      });

      writeProjectFile(
        root,
        "notes/valid-full.md",
        `---
title: Full Note
published_date: "2026-12-22"
updated_at: "2026-12-22T10:15:00+07:00"
count: 1
---

# Full Note

## Summary

Core summary paragraph.

## Optional Notes

Extra notes included cleanly.
`,
      );
      const resFull = await service.validateDocument("notes/valid-full.md");
      expect(resFull.status).toBe("valid");
      expect(resFull.violations).toEqual([]);
    },
  );

  test.skipIf(!SCHEMATTER_BIN)(
    "enforces required frontmatter, types, date/date-time formats, headings, depth, and additionalSections",
    async () => {
      if (!SCHEMATTER_BIN) return;
      const service = new SchemaService({
        workspaceRoot: root,
        schematterBinary: SCHEMATTER_BIN,
      });

      writeProjectFile(
        root,
        "notes/invalid.md",
        `---
published_date: "2026-99-99"
updated_at: "yesterday"
count: "three"
---

# Broken Note

## Extra Forbidden Section

Unexpected section.

### Too Deep Heading

Nested beyond maxDepth.
`,
      );

      const res = await service.validateDocument("notes/invalid.md");
      expect(res.status).toBe("invalid");
      expect(res.violations.length).toBeGreaterThanOrEqual(5);

      const keywords = new Set(res.violations.map((v) => v.keyword));
      expect(keywords.has("required")).toBe(true);
      expect(keywords.has("type")).toBe(true);
      expect(keywords.has("format")).toBe(true);
      expect(keywords.has("minContains")).toBe(true);
      expect(keywords.has("additionalSections")).toBe(true);

      // Every violation must have message, breadcrumb, schemaPath, and NO fabricated line/column
      for (const v of res.violations) {
        expect(v.message.length).toBeGreaterThan(0);
        expect(Array.isArray(v.breadcrumb)).toBe(true);
        expect(v.schemaPath.startsWith("/")).toBe(true);
        expect(v.location).toBeUndefined();
      }

      // Hints from schema descriptions are propagated
      const countViolation = res.violations.find((v) =>
        v.breadcrumb.includes("count"),
      );
      expect(countViolation?.hint).toBe("Positive integer count");
    },
  );

  test.skipIf(!SCHEMATTER_BIN)(
    "allows same-document #/$defs $ref offline and blocks external http/file/relative $ref without network or disk access",
    async () => {
      if (!SCHEMATTER_BIN) return;
      const service = new SchemaService({
        workspaceRoot: root,
        schematterBinary: SCHEMATTER_BIN,
      });

      // 1. Same-document $defs works offline
      writeProjectFile(
        root,
        "local-defs/.openlia/schemas.toml",
        `version = 1\n[schemas.def]\nmatch = ["*.md"]\nschema = "schemas/def.yaml"\n`,
      );
      writeProjectFile(
        root,
        "local-defs/.openlia/schemas/def.yaml",
        `$schema: https://document-schema.org/draft/2026-06/schema
$defs:
  summarySection:
    header:
      const: "Summary"
    minContains: 1
    maxContains: 1
    blocks:
      - type: paragraph
        minContains: 1
sections:
  - $ref: "#/$defs/summarySection"
additionalSections: false
`,
      );
      writeProjectFile(root, "local-defs/ok.md", "# Summary\n\nValid body.\n");
      const defsRes = await service.validateDocument("local-defs/ok.md");
      expect(defsRes.status).toBe("valid");

      // 2. External HTTP $ref must NEVER contact a local HTTP server
      let httpHits = 0;
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch() {
          httpHits++;
          return new Response("sections: []\n");
        },
      });
      try {
        writeProjectFile(
          root,
          "ext-http/.openlia/schemas.toml",
          `version = 1\n[schemas.bad]\nmatch = ["*.md"]\nschema = "schemas/bad.yaml"\n`,
        );
        writeProjectFile(
          root,
          "ext-http/.openlia/schemas/bad.yaml",
          `$schema: https://document-schema.org/draft/2026-06/schema
sections:
  - $ref: "http://127.0.0.1:${server.port}/remote.yaml"
`,
        );
        writeProjectFile(root, "ext-http/doc.md", "# Test\n");
        const httpRes = await service.validateDocument("ext-http/doc.md");
        expect(httpRes.status).toBe("error");
        expect(httpRes.error?.code).toBe("invalid_schema");
        expect(httpHits).toBe(0);
      } finally {
        server.stop(true);
      }

      // 3. External file:// and relative disk $ref must be rejected
      const secretFile = join(root, "secret-target.yaml");
      writeFileSync(secretFile, "sections: []\n", "utf8");

      writeProjectFile(
        root,
        "ext-file/.openlia/schemas.toml",
        `version = 1\n[schemas.bad]\nmatch = ["*.md"]\nschema = "schemas/bad.yaml"\n`,
      );
      writeProjectFile(
        root,
        "ext-file/.openlia/schemas/bad.yaml",
        `$schema: https://document-schema.org/draft/2026-06/schema
sections:
  - $ref: "file://${secretFile}"
`,
      );
      writeProjectFile(root, "ext-file/doc.md", "# Test\n");
      const fileRefRes = await service.validateDocument("ext-file/doc.md");
      expect(fileRefRes.status).toBe("error");
      expect(fileRefRes.error?.code).toBe("invalid_schema");
      // Error message must not expose temp directory paths
      expect(fileRefRes.error?.message).not.toContain("openlia-schematter-");
    },
  );

  test.skipIf(!SCHEMATTER_BIN)(
    "CLI openlia-schema enforces exit codes 0/1/2, --require-schema, batch precedence, and validates example project",
    async () => {
      if (!SCHEMATTER_BIN) return;
      const env = {
        ...process.env,
        OPENLIA_SCHEMATTER_BINARY: SCHEMATTER_BIN,
      };

      const runCli = async (args: string[]) => {
        const proc = Bun.spawn(["bun", CLI_ENTRYPOINT, ...args], {
          cwd: REPO_ROOT,
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { stdout, stderr, exitCode };
      };

      // doctor on example project -> exit 0
      const doctorRun = await runCli([
        "doctor",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(doctorRun.exitCode).toBe(0);
      const doctorJson = JSON.parse(doctorRun.stdout) as SchemaDoctorResult;
      expect(doctorJson.status).toBe("ok");
      expect(doctorJson.registries[0]?.bindings.length).toBe(3);

      // list on example project -> exit 0
      const listRun = await runCli([
        "list",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(listRun.exitCode).toBe(0);
      const listJson = JSON.parse(listRun.stdout) as SchemaListResult;
      expect(listJson.status).toBe("ok");
      expect(listJson.registries[0]?.bindings.map((b) => b.id)).toEqual([
        "family-profile",
        "recipe",
        "weekly-menu",
      ]);

      // resolve prospective document -> exit 0
      const resolveRun = await runCli([
        "resolve",
        "thuc-don-tuan-2027-02-01.md",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(resolveRun.exitCode).toBe(0);
      const resolveJson = JSON.parse(resolveRun.stdout) as SchemaResolveResult;
      expect(resolveJson.status).toBe("bound");
      expect(resolveJson.schema?.id).toBe("weekly-menu");

      // valid document -> exit 0
      const validRun = await runCli([
        "validate",
        "thuc-don-tuan-2026-12-21.md",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(validRun.exitCode).toBe(0);
      const validJson = JSON.parse(validRun.stdout) as SchemaValidationResult;
      expect(validJson.status).toBe("valid");

      // invalid document -> exit 1
      const invalidRun = await runCli([
        "validate",
        "thuc-don-tuan-2026-12-28-invalid.md",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(invalidRun.exitCode).toBe(1);
      const invalidJson = JSON.parse(
        invalidRun.stdout,
      ) as SchemaValidationResult;
      expect(invalidJson.status).toBe("invalid");
      expect(invalidJson.violations.length).toBeGreaterThan(0);

      // unbound document -> exit 0 normally, exit 1 with --require-schema
      const unboundOk = await runCli([
        "validate",
        "README.md",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(unboundOk.exitCode).toBe(0);
      expect(
        (JSON.parse(unboundOk.stdout) as SchemaValidationResult).status,
      ).toBe("unbound");

      const unboundStrict = await runCli([
        "validate",
        "README.md",
        "--require-schema",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(unboundStrict.exitCode).toBe(1);

      // recursive validation on example project -> exit 1 (3 valid, 1 invalid, 1 unbound)
      const treeRun = await runCli([
        "validate",
        "--recursive",
        "--workspace-root",
        EXAMPLE_PROJECT_ROOT,
        "--json",
      ]);
      expect(treeRun.exitCode).toBe(1);
      const treeJson = JSON.parse(treeRun.stdout) as SchemaTreeValidationResult;
      expect(treeJson.summary.valid).toBe(3);
      expect(treeJson.summary.invalid).toBe(1);
      expect(treeJson.summary.unbound).toBe(1);
      expect(treeJson.summary.error).toBe(0);

      // recursive batch exit-code precedence: error (2) beats invalid (1)
      writeProjectFile(root, "broken/.openlia/schemas.toml", "version = 99\n");
      writeProjectFile(root, "broken/doc.md", "# Broken\n");
      writeProjectFile(root, "notes/bad.md", "# Missing frontmatter\n");
      const errTreeRun = await runCli([
        "validate",
        "--recursive",
        "--workspace-root",
        root,
        "--json",
      ]);
      expect(errTreeRun.exitCode).toBe(2);
      const errTreeJson = JSON.parse(
        errTreeRun.stdout,
      ) as SchemaTreeValidationResult;
      expect(errTreeJson.summary.error).toBeGreaterThan(0);
      expect(errTreeJson.summary.invalid).toBeGreaterThan(0);
    },
  );
});

describe("Workspace Schemas — Workspace UI HTTP API", () => {
  let root: string;
  let skillsRoot: string;
  let agentRoot: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "openlia-schema-api-ws-"));
    skillsRoot = mkdtempSync(join(tmpdir(), "openlia-schema-api-skills-"));
    agentRoot = mkdtempSync(join(tmpdir(), "openlia-schema-api-agent-"));

    writeProjectFile(
      root,
      ".openlia/schemas.toml",
      `version = 1\n[schemas.note]\nmatch = ["notes/*.md"]\nschema = "schemas/note.yaml"\n`,
    );
    writeProjectFile(root, ".openlia/schemas/note.yaml", SIMPLE_NOTE_SCHEMA);
    writeProjectFile(
      root,
      "notes/valid.md",
      `---
title: Saved Valid
published_date: "2026-12-21"
updated_at: "2026-12-21T09:00:00Z"
count: 2
---

# Saved Valid

## Summary

Valid saved content.
`,
    );
    writeProjectFile(root, "README.md", "# Unbound\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(skillsRoot, { recursive: true, force: true });
    rmSync(agentRoot, { recursive: true, force: true });
  });

  test.skipIf(!SCHEMATTER_BIN)(
    "enforces authentication, workspace-only scope, saved vs buffer validation, tree validation, and .openlia file editing",
    async () => {
      if (!SCHEMATTER_BIN) return;
      const handler = createWorkspaceHandler({
        workspaceRoot: root,
        skillsRoot,
        dataRoot: agentRoot,
        authRequired: true,
        authProvider: "password",
        username: "admin",
        password: "secret-password",
        sessionDatabasePath: join(agentRoot, ".sessions.sqlite"),
        schematterBinary: SCHEMATTER_BIN,
      });

      // 1. Unauthenticated requests rejected with 401
      const unauth = await handler(
        new Request(
          "http://localhost/api/workspace/schemas/resolve?path=notes/valid.md",
        ),
      );
      expect(unauth.status).toBe(401);

      // Log in to obtain authenticated session cookie
      const loginRes = await handler(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: JSON.stringify({
            username: "admin",
            password: "secret-password",
          }),
        }),
      );
      expect(loginRes.status).toBe(200);
      const rawCookie = loginRes.headers.get("set-cookie") ?? "";
      const sessionCookie = rawCookie.split(";")[0] ?? "";
      expect(sessionCookie.length).toBeGreaterThan(0);

      const getHeaders = { Cookie: sessionCookie };
      const postHeaders = {
        Cookie: sessionCookie,
        "Content-Type": "application/json",
        Origin: "http://localhost",
      };

      // 2. Non-workspace scopes rejected (404 on scope path, 400 on scope param/body)
      const skillsPath = await handler(
        new Request(
          "http://localhost/api/skills/schemas/resolve?path=foo/SKILL.md",
          { headers: getHeaders },
        ),
      );
      expect(skillsPath.status).toBe(404);

      const agentScopeParam = await handler(
        new Request(
          "http://localhost/api/workspace/schemas/resolve?path=AGENTS.md&scope=agent",
          { headers: getHeaders },
        ),
      );
      expect(agentScopeParam.status).toBe(400);

      const skillsScopeBody = await handler(
        new Request("http://localhost/api/workspace/schemas/validate", {
          method: "POST",
          headers: postHeaders,
          body: JSON.stringify({ path: "notes/valid.md", scope: "skills" }),
        }),
      );
      expect(skillsScopeBody.status).toBe(400);

      // 3. Resolve bound and prospective documents
      const resolveRes = await handler(
        new Request(
          "http://localhost/api/workspace/schemas/resolve?path=notes/new-draft.md",
          { headers: getHeaders },
        ),
      );
      expect(resolveRes.status).toBe(200);
      const resolved = (await resolveRes.json()) as SchemaResolveResult;
      expect(resolved.status).toBe("bound");
      expect(resolved.schema?.id).toBe("note");

      // 4. Validate saved document (valid)
      const savedValRes = await handler(
        new Request("http://localhost/api/workspace/schemas/validate", {
          method: "POST",
          headers: postHeaders,
          body: JSON.stringify({ path: "notes/valid.md" }),
        }),
      );
      expect(savedValRes.status).toBe(200);
      const savedVal = (await savedValRes.json()) as SchemaValidationResult;
      expect(savedVal.status).toBe("valid");
      expect(savedVal.source).toBe("saved");

      // 5. Validate unsaved buffer (invalid) without modifying saved file
      const draftValRes = await handler(
        new Request("http://localhost/api/workspace/schemas/validate", {
          method: "POST",
          headers: postHeaders,
          body: JSON.stringify({
            path: "notes/valid.md",
            content: "# Draft missing frontmatter\n",
          }),
        }),
      );
      expect(draftValRes.status).toBe(200);
      const draftVal = (await draftValRes.json()) as SchemaValidationResult;
      expect(draftVal.status).toBe("invalid");
      expect(draftVal.source).toBe("buffer");
      expect(draftVal.violations.length).toBeGreaterThan(0);

      // 6. List schemas and validate folder tree
      const listRes = await handler(
        new Request("http://localhost/api/workspace/schemas", {
          headers: getHeaders,
        }),
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as SchemaListResult;
      expect(listBody.status).toBe("ok");
      expect(listBody.registries[0]?.bindings[0]?.id).toBe("note");

      const treeRes = await handler(
        new Request("http://localhost/api/workspace/schemas/validate-tree", {
          method: "POST",
          headers: postHeaders,
          body: JSON.stringify({ path: "" }),
        }),
      );
      expect(treeRes.status).toBe(200);
      const treeBody = (await treeRes.json()) as SchemaTreeValidationResult;
      expect(treeBody.summary).toEqual({
        total: 2,
        valid: 1,
        invalid: 0,
        unbound: 1,
        error: 0,
      });

      // 7. Existing /api/workspace/file can inspect and edit .openlia/schemas.toml
      const readRegRes = await handler(
        new Request(
          "http://localhost/api/workspace/file?path=.openlia/schemas.toml",
          { headers: getHeaders },
        ),
      );
      expect(readRegRes.status).toBe(200);
      const regFile = (await readRegRes.json()) as {
        content: string;
        editable: boolean;
        revision: string;
      };
      expect(regFile.editable).toBe(true);
      expect(regFile.content).toContain("[schemas.note]");

      const editRegRes = await handler(
        new Request("http://localhost/api/workspace/file", {
          method: "PUT",
          headers: postHeaders,
          body: JSON.stringify({
            path: ".openlia/schemas.toml",
            content: `${regFile.content}\n# edited via Workspace UI\n`,
            expected_revision: regFile.revision,
          }),
        }),
      );
      expect(editRegRes.status).toBe(200);
    },
  );
});
