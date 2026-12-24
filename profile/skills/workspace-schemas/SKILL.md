---
name: workspace-schemas
description: Propose, author, validate, and safely evolve directory-scoped Workspace Schemas (.openlia/schemas.toml and upstream Document Schema draft/2026-06 YAML files) for Markdown projects in /opt/data/workspace.
version: 0.2.0
---

# Workspace Schemas Authoring & Lifecycle

Workspace Schemas attach declarative structural contracts to Markdown documents inside `/opt/data/workspace` using `.openlia/schemas.toml` (version `1`) and upstream [Document Schema (`draft/2026-06`)](https://document-schema.org/) YAML files validated offline by `schematter`.

---

## 1. When to Create or Propose a Schema (Case-by-Case)

- **Never silently auto-create `.openlia/schemas.toml`** when creating a new folder or one-off note.
- **Keep freeform folders unbound** for brainstorms, scratchpads, research dumps, or ad-hoc notes where rigid structure would add friction.
- **Propose a schema and wait for user confirmation** when a workspace folder clearly holds recurring structured documents:
  - Periodic plans or logs (weekly menus, workout logs, meeting notes, project status updates).
  - Collections with consistent metadata (recipes, book notes, specs, decision records).
  - Documents read by workspace scripts or backing OpenUI views.
- **Create immediately** when the user explicitly requests a schema, template contract, or validation rules for a folder.

---

## 2. Registry Format (`.openlia/schemas.toml`)

Place `.openlia/schemas.toml` inside the project directory it governs:

```toml
version = 1

[schemas.weekly-plan]
match = ["week-*.md"]
schema = "schemas/weekly-plan.yaml"

[schemas.recipe]
match = ["recipes/**/*.md"]
schema = "schemas/recipe.yaml"
```

Strict registry rules:

- `version` must be integer `1`. Only top-level keys `version` and `schemas` are allowed.
- Each `[schemas.<id>]` entry allows **only** `match` and `schema` (no extra keys).
- `match`: non-empty array of relative POSIX globs evaluated from the directory containing `.openlia/` (supports exact names, `*`, `?`, `**`, spaces, and Unicode; no `..`, leading `/`, or `\`).
- `schema`: path **relative to `.openlia/`** (e.g., `schemas/weekly-plan.yaml` resolves to `<folder>/.openlia/schemas/weekly-plan.yaml`). Must stay inside `.openlia/` with no symlinks.
- **Nearest-ancestor precedence (no merging)**: Only the closest ancestor `.openlia/schemas.toml` is evaluated; parent registries are not inherited.
- **No overlapping patterns**: If 2 or more bindings match the same document, resolution fails with `ambiguous_binding` (exit code `2`).

---

## 3. Upstream Document Schema (`draft/2026-06`) Reference

Always start schema files with:

```yaml
$schema: https://document-schema.org/draft/2026-06/schema
```

### Supported Top-Level Keywords

- `$schema`, `$id`, `description`
- `frontmatter`: standard JSON Schema (Draft 2020-12) with format assertions (`date`, `date-time`, etc.)
- `maxDepth`: maximum heading nesting depth (integer, e.g. `2` allows H1–H2)
- `maxTokens`: BPE token budget (`o200k_base`)
- `sections`: ordered array of heading section definitions (top-level `# H1` is matched by the outer `sections` list)
- `blocks`: body block constraints before subsections
- `additionalSections`: `false` (disallow unlisted sections) or fallback schema
- `additionalBlocks`: `false` (disallow unlisted blocks) or fallback schema
- `$defs`: same-document reusable definitions referenced via `$ref: "#/$defs/<name>"`

### Section & Block Keywords

- **Section matching**:
  - `header`: `{ const: "Exact Heading" }`, `{ pattern: "^Regex .+" }`, `{ enum: [...] }`, `minLength`, `maxLength`, `maxTokens`
  - `minContains` (default `1`; use `0` for optional sections) and `maxContains`
  - `description` (surfaced as validation guidance `hint` to humans and agents)
  - Nested `sections`, `blocks`, `additionalSections`, `additionalBlocks`
- **Block constraints (`blocks`)**:
  - `type`: `paragraph`, `bullet-list`, `ordered-list`, `code`, `quote`, or `table` (or an array such as `[bullet-list, ordered-list]`)
  - `minContains` / `maxContains`
  - Lists: `minItems`, `maxItems`, `items` (`text`, `maxTokens`)
  - Code blocks: `lang` (`const` or `enum`)

### Common Invalid Keywords to Avoid

Do **not** use these unsupported keywords — `schematter` rejects them as `invalid_schema`:

- Do **not** use top-level `title:` (use `description:` instead).
- Do **not** use `heading:` or `heading_pattern:` (use `header: { const: ... }` or `header: { pattern: ... }`).
- Do **not** use `required: true` on sections or blocks (use `minContains: 1` / `minContains: 0`).
- Do **not** use `type: list` (use `bullet-list` or `ordered-list`).
- Do **not** use external `$ref` URLs (`http:`, `https:`, `file:`) or cross-file relative `$ref`s — external `$ref` resolution is disabled offline; keep shared definitions in same-document `$defs`.

---

## 4. Safe Schema Evolution Workflow (Updating Existing Schemas)

Never edit a schema or registry merely to silence a document validation error. When the user **asks** to update a folder's schema (or confirms a proposed update):

1. **Inspect current contract**: Read `<folder>/.openlia/schemas.toml` and the governing `.openlia/schemas/*.yaml` file.
2. **Apply targeted edits**: Update the schema or registry cleanly using valid `draft/2026-06` keywords.
3. **Verify compilation**:

   ```bash
   openlia-schema doctor <folder> --json
   ```

   Require `"status": "ok"` (exit code `0`) before continuing.

4. **Assess impact on existing documents**:

   ```bash
   openlia-schema validate --recursive <folder> --json
   ```

5. **Report impact & ask before migrating historical files**:
   - Summarize `valid`, `invalid`, `unbound`, and `error` counts and list any existing documents that became invalid under the updated schema.
   - Ask the user how to proceed before modifying historical documents:
     1. Leave existing/historical documents untouched (enforce the updated rule only on new/edited documents),
     2. Relax the new requirement to optional (`minContains: 0` or remove from `frontmatter.required`) so older files remain valid, or
     3. Update affected existing documents using user-confirmed values (**never fabricate missing facts**).

---

## 5. CLI Commands & Exit Codes (`openlia-schema`)

```bash
# Resolve applicable schema (works before a document exists)
openlia-schema resolve <path> --json

# Validate a single Markdown document
openlia-schema validate <path> --json

# Validate an entire folder recursively
openlia-schema validate --recursive <folder> --json

# List registries and bindings
openlia-schema list <folder> --json

# Compile-check all registries and bound schemas
openlia-schema doctor <folder> --json
```

Exit codes:

- `0` — `valid` or `unbound` (unless `--require-schema` is passed)
- `1` — `invalid` (document violated schema rules; fix document or report missing required facts)
- `2` — `error` (registry/schema/configuration/I/O/timeout error; report to user and diagnose with `openlia-schema doctor`)

See [references/examples.md](references/examples.md) for copy-ready `.openlia/schemas.toml` and `draft/2026-06` YAML templates.
