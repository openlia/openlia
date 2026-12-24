# Workspace Schemas

**Workspace Schemas** let you attach declarative structural contracts to Markdown documents inside `/opt/data/workspace` using the upstream [Document Schema (`draft/2026-06`)](https://document-schema.org/) specification and the pinned [`schematter`](https://github.com/iwe-org/schematter) validator.

> **Markdown defines the data. Document Schema defines the contract. OpenUI defines the presentation. Hermes provides the intelligence.**

---

## 1. Why Use Workspace Schemas?

Plain-text Markdown is flexible, which makes it easy for humans, agents, or scripts to accidentally drift on frontmatter fields, date formats, or required sections. Workspace Schemas solve that without introducing a database or proprietary format:

- **Opt-in and directory-scoped**: Only folders that contain `.openlia/schemas.toml` participate; existing workspaces remain completely unaffected.
- **Deterministic before creation**: A document's schema can be resolved before the file is created, so Hermes Agent and workspace scripts can inspect the contract up front.
- **Offline and local**: Validation executes locally through the pinned `schematter` binary with zero network requests.
- **Shared across humans, Hermes, and scripts**: Workspace UI, Hermes Agent, and user Python/shell scripts all rely on the exact same resolver, validator adapter, and exit-code contract.

---

## 2. Directory-Scoped Configuration

Place a `.openlia/` directory inside any workspace project folder:

```text
/opt/data/workspace/
└── family-menu-plan/
    ├── .openlia/
    │   ├── schemas.toml
    │   └── schemas/
    │       ├── weekly-menu.yaml
    │       ├── recipe.yaml
    │       └── family-profile.yaml
    ├── ho-so-an-uong-gia-dinh.md
    ├── thuc-don-tuan-2026-12-21.md
    └── recipes/
        └── pho-bo.md
```

### Registry Format (`.openlia/schemas.toml`)

```toml
version = 1

[schemas.weekly-menu]
match = ["thuc-don-tuan-*.md"]
schema = "schemas/weekly-menu.yaml"

[schemas.recipe]
match = ["recipes/**/*.md"]
schema = "schemas/recipe.yaml"

[schemas.family-profile]
match = ["ho-so-an-uong-gia-dinh.md"]
schema = "schemas/family-profile.yaml"
```

Rules enforced by the parser:

- `version` must be integer `1`. Unsupported versions fail explicitly (`unsupported_registry_version`).
- Only top-level keys `version` and `schemas` are accepted; unknown keys fail explicitly (`invalid_registry`).
- Each `[schemas.<id>]` entry requires:
  - `match`: non-empty list of relative POSIX glob patterns evaluated from the directory containing `.openlia/` (supports exact filenames, `*`, `?`, and recursive `**`, as well as spaces and Unicode paths). Traversal segments (`..`), leading `/`, and backslashes are rejected.
  - `schema`: path to a Document Schema YAML file **relative to `.openlia/`** (for example `schemas/weekly-menu.yaml` resolves to `<project>/.openlia/schemas/weekly-menu.yaml`). Paths escaping `.openlia/` or targeting symlinks/protected directories are rejected.

### Schema Resolution Precedence

When resolving a Markdown document path inside `/opt/data/workspace`:

1. Paths inside `.openlia/` itself are treated as **unbound** (configuration files are never validated as user documents).
2. OpenLia walks upward from the document's directory toward the workspace root until it finds the **nearest ancestor directory** containing `.openlia/schemas.toml`.
3. Only that nearest registry is evaluated — parent registries are **not** merged or inherited.
4. Matching outcomes:
   - **0 bindings match**: `unbound` (normal for freeform documents such as `README.md`).
   - **1 binding matches**: `bound` to that schema.
   - **2 or more bindings match**: `error` (`ambiguous_binding`). Configuration conflicts are never silently resolved by order.
5. Resolution works for **prospective** (not-yet-created) paths as well, enabling pre-creation discovery.

---

## 3. Authoring a Document Schema File

Schema files use standard upstream Document Schema (`draft/2026-06`) YAML without OpenLia-specific extensions:

```yaml
$schema: https://document-schema.org/draft/2026-06/schema
$id: https://openlia.example/schemas/weekly-menu
description: Weekly family meal plan contract.

frontmatter:
  type: object
  required: [week_start, servings, status]
  additionalProperties: false
  properties:
    week_start:
      type: string
      format: date
      description: ISO 8601 Monday date (YYYY-MM-DD).
    servings:
      type: integer
      minimum: 1
    status:
      type: string
      enum: [draft, approved, completed]

maxDepth: 3

sections:
  - header:
      pattern: "^Weekly Menu .+"
    minContains: 1
    maxContains: 1
    sections:
      - header:
          const: "Overview"
        minContains: 1
        maxContains: 1
        blocks:
          - type: paragraph
            minContains: 1
      - header:
          const: "Notes"
        minContains: 0
        maxContains: 1
        blocks:
          - type: paragraph
            minContains: 1
    additionalSections: false

additionalSections: false
```

Key upstream `draft/2026-06` conventions:

- `frontmatter`: standard JSON Schema Draft 2020-12 with format assertions enabled (`date`, `date-time`, etc.).
- `sections`: ordered heading tree matched with `header` (`const`, `pattern`, `enum`, `minLength`, `maxLength`, `maxTokens`) and `minContains` / `maxContains`.
- `blocks`: block constraints using `type: paragraph | bullet-list | ordered-list | code | quote | table` (kebab-case list names).
- `additionalSections: false` / `additionalBlocks: false`: closes the scope to prevent unlisted headings or blocks.
- Same-document `$defs` and `$ref: "#/$defs/..."` are supported offline.
- Run `openlia-schema doctor` after editing a schema to verify it compiles cleanly.

See the complete working example in [`examples/workspace-schemas/family-menu-plan/`](../examples/workspace-schemas/family-menu-plan/README.md).

---

## 4. Runtime CLI (`openlia-schema`)

Both the Hermes container and the Workspace UI container include `/usr/local/bin/openlia-schema` and the pinned `/usr/local/bin/schematter` binary.

### Commands

```bash
# Resolve the governing schema for an existing or prospective document
openlia-schema resolve family-menu-plan/thuc-don-tuan-2027-01-04.md
openlia-schema resolve family-menu-plan/thuc-don-tuan-2027-01-04.md --json

# Validate a single Markdown document
openlia-schema validate family-menu-plan/thuc-don-tuan-2026-12-21.md
openlia-schema validate family-menu-plan/thuc-don-tuan-2026-12-28-invalid.md --json

# Require a schema binding (treat unbound documents as exit code 1)
openlia-schema validate family-menu-plan/README.md --require-schema

# Validate a folder recursively
openlia-schema validate --recursive family-menu-plan
openlia-schema validate --recursive family-menu-plan --json

# List registries and bindings under a directory
openlia-schema list family-menu-plan --json

# Diagnose registries and compile-check every bound schema
openlia-schema doctor family-menu-plan
```

Optional global flag `--workspace-root <dir>` overrides the workspace root (default: `OPENLIA_WORKSPACE_ROOT`, `/opt/data/workspace`, or the current directory).

### Validation Statuses and Exit Codes

| Status    | Meaning                                                                             | Default Exit Code | With `--require-schema` |
| :-------- | :---------------------------------------------------------------------------------- | :---------------- | :---------------------- |
| `valid`   | Bound document passed `schematter` validation.                                      | `0`               | `0`                     |
| `unbound` | No schema binding applies to the document path.                                     | `0`               | `1`                     |
| `invalid` | Bound document violated one or more schema rules (`violations` populated).          | `1`               | `1`                     |
| `error`   | Invalid registry, ambiguous binding, missing/invalid schema, I/O, or timeout error. | `2`               | `2`                     |

For recursive validation (`--recursive`), exit codes follow strict precedence: **`2` (any error) > `1` (any invalid, or unbound with `--require-schema`) > `0`**.

---

## 5. Hermes Agent Workflow

OpenLia combines three lightweight layers so Hermes Agent uses Workspace Schemas reliably without blocking normal writing or adding overhead to unbound folders:

1. **Managed `AGENTS.md` Document Contracts**: OpenLia maintains a bounded `<!-- BEGIN OPENLIA DOCUMENT CONTRACTS -->` block in `/opt/data/AGENTS.md` (reconciled idempotently on `openlia deploy` without disturbing user-authored instructions). Hermes is instructed to:
   - Run `openlia-schema resolve <path> --json` before creating or editing Markdown documents in a project folder and read the governing `.openlia/schemas/*.yaml` file when bound.
   - Run `openlia-schema validate <path> --json` (or `openlia-schema validate --recursive <folder> --json` after multi-file edits) and fix violations before concluding.
   - Handle new workspace domains **case-by-case**: never silently auto-create `.openlia/schemas.toml`; keep ad-hoc notes unbound, propose a schema for recurring structured domains, and create one only when the user requests or confirms it.
   - Follow a **safe schema evolution** workflow when asked to update an existing schema: load the `workspace-schemas` skill, edit the registry or schema YAML, verify with `openlia-schema doctor <folder> --json` (exit code `0`), run `openlia-schema validate --recursive <folder> --json` to assess impact on existing files, report regressions, and ask the user before migrating historical documents (never fabricating missing facts).
2. **Bundled `workspace-schemas` Skill**: OpenLia seeds `workspace-schemas` (`openlia://skills/workspace-schemas/SKILL.md` and `references/examples.md`) into `/opt/data/skills/` on first deploy (preserving user edits on upgrades). It gives Hermes a concise, `schematter`-verified reference for `.openlia/schemas.toml`, upstream Document Schema `draft/2026-06` keywords, invalid keywords to avoid, copy-ready templates, and the safe schema evolution checklist.
3. **Advisory Post-Write Schema Alert Hook**: Inside the Hermes container, `openlia_schema_hook.py` (installed via `.pth` startup hook alongside OpenLia's link rewriter) observes Hermes `write_file` and `patch` tool completions on Markdown files under `OPENLIA_WORKSPACE_ROOT`:
   - **Non-blocking and fail-open**: File writes are never blocked or reverted, and missing binaries or timeouts fail open silently.
   - **Zero overhead for unbound folders**: If no ancestor `.openlia/schemas.toml` exists, no subprocess is spawned.
   - **Alert on violation or config error only**: When validation returns `invalid` (exit `1`) or `error` (exit `2`), structured diagnostics and next-step guidance are attached directly to the tool result (`schema_validation` JSON field or `[OPENLIA SCHEMA ALERT]` text block) so Hermes sees the issue immediately and self-corrects. Valid and unbound writes remain untouched.
   - **Opt-out**: Set `OPENLIA_SCHEMA_POST_WRITE_HOOK=0` in the Hermes environment to disable automatic post-write checks.

---

## 6. Workspace UI Experience

In the **Workspace** scope (`/opt/data/workspace`), opening any Markdown document displays a lightweight schema bar above the editor/preview:

- **Statuses**: `No schema`, `Not validated`, `Validating...`, `Valid`, `Invalid · N violations`, `Stale · modified since last check`, and `Schema error`.
- **Source indicator**: Clearly shows whether the result reflects the `Saved` file or an `Unsaved draft`.
- **Inspect schema**: Click `Schema: <id>` to open the governing `.openlia/schemas/*.yaml` file directly in the editor.
- **Manual and post-save validation**: Click **Validate** at any time (validates the unsaved editor buffer when dirty, or the saved file when clean). Saving a bound Markdown document is **never blocked** by validation failures — drafts save normally and trigger an automatic post-save validation check.
- **Diagnostics and navigation**: Violations list the schema keyword, document breadcrumb, schema pointer, message, and schema `description` guidance, with best-effort line jump buttons for frontmatter keys and headings.
- **Folder validation**: Use **Validate Folder** in any workspace folder's action menu (`...`) to run bounded recursive validation and jump directly to invalid files.
- **Scope isolation**: Schema bars, folder validation, and `/api/workspace/schemas/*` endpoints are strictly limited to the **Workspace** scope and never expose **Skills** or **Agent** files.

---

## 7. Integrating with Workspace Scripts

Any script in `/opt/data/workspace` can call `openlia-schema validate <path> --json` and inspect exit codes `0`/`1`/`2` plus the structured JSON payload. See [`examples/workspace-schemas/family-menu-plan/validate_menu.py`](../examples/workspace-schemas/family-menu-plan/validate_menu.py) for a complete stdlib-only Python integration.

---

## 8. Security Restrictions

Registries, schemas, and Markdown documents are treated as untrusted workspace data:

- **Workspace containment**: All document, registry, and schema paths must stay within the workspace root; path traversal (`..`), protected directories (such as `.git` or `node_modules`), and symlinks anywhere along the path (document, `.openlia/`, `schemas.toml`, or schema YAML) are rejected.
- **Offline validation & restricted `$ref`**: OpenLia stages verified schema bytes into an isolated mode-`0700` temporary directory and invokes `schematter validate --schema <staged> -f json` via argument arrays (no shell interpolation), passing document bytes on `stdin` and **never** passing `--resolve-refs` or `--ref`. Same-document `#/$defs/...` references work offline; remote `http:`/`https:`, `file://`, and arbitrary disk `$ref`s are rejected without network or host filesystem access.
- **Bounded execution**: Subprocess timeout, stdout/stderr size caps, document/schema byte limits, bounded recursive traversal, and bounded concurrency (`4`) prevent resource exhaustion.
- **Sanitized errors**: Temporary staging paths and host absolute paths are stripped from structured API and CLI errors.
- **No privilege escalation**: Schema `description` fields are advisory guidance only and never override Hermes approvals, permissions, or secret isolation.

---

## 9. Upstream Specification and Validator Limitations

- **Diagnostic line numbers**: `schematter` `v0.2.0` emits structural breadcrumbs (`["frontmatter", "servings"]`, `["Heading", "Subheading"]`) and JSON Pointer `schemaPath` values, but does **not** emit line or column numbers. OpenLia never fabricates line numbers in structured JSON diagnostics (`location` is omitted); Workspace UI provides best-effort editor line navigation for frontmatter keys and Markdown headings.
- **YAML 1.2 date values**: Under YAML 1.2 Core Schema (used by `schematter` `v0.2.0`), both unquoted (`2026-12-21`) and quoted (`"2026-12-21"`) ISO dates validate cleanly as `type: string, format: date`. Quoting date strings is still good practice if other YAML 1.1 parsers read the same files.
- **Cross-file `$ref`**: Disabled by default for workspace isolation; keep reusable definitions in same-document `$defs`.
- **Table column typing**: Document Schema `draft/2026-06` validates table block presence (`type: table`), not typed per-column table schemas.

---

## 10. Troubleshooting

| Error Code                     | Likely Cause                                                         | Resolution                                                                                     |
| :----------------------------- | :------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| `unsupported_registry_version` | `.openlia/schemas.toml` sets `version` other than `1`.               | Set `version = 1`.                                                                             |
| `invalid_registry`             | Malformed TOML, unknown key, invalid glob, or escaping schema path.  | Run `openlia-schema doctor` and fix the reported key or path.                                  |
| `ambiguous_binding`            | Two or more `[schemas.<id>]` bindings match the same document path.  | Narrow `match` globs so each document path matches at most one binding.                        |
| `missing_schema`               | `schema = "..."` file does not exist under `.openlia/`.              | Create the missing YAML file or fix the relative path in `.openlia/schemas.toml`.              |
| `invalid_schema`               | Schema YAML has unknown keywords, syntax errors, or external `$ref`. | Run `openlia-schema doctor` to inspect `schematter` compile errors; use same-document `$defs`. |
| `symlink_forbidden`            | Document, `.openlia/`, registry, or schema file is a symlink.        | Replace symlinks with regular files/directories inside the workspace.                          |
| `validator_unavailable`        | `schematter` binary is not installed or not on `PATH`.               | Redeploy with `openlia deploy --release` or set `OPENLIA_SCHEMATTER_BINARY` for local dev.     |
