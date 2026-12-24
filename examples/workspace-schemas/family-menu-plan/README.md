# Family Menu Plan — Workspace Schemas Example

This example workspace project demonstrates directory-scoped **Workspace Schemas** in OpenLia using the upstream [Document Schema (`draft/2026-06`)](https://document-schema.org/) specification and the pinned [`schematter`](https://github.com/iwe-org/schematter) validator.

## Project Layout

```text
family-menu-plan/
├── .openlia/
│   ├── schemas.toml                 # Directory-scoped schema registry (version = 1)
│   └── schemas/
│       ├── weekly-menu.yaml         # Weekly meal plan contract
│       ├── recipe.yaml              # Household recipe contract
│       └── family-profile.yaml      # Dietary preferences and allergy profile
├── ho-so-an-uong-gia-dinh.md        # Valid dietary profile
├── recipes/
│   └── pho-bo.md                    # Valid recipe
├── thuc-don-tuan-2026-12-21.md      # Valid weekly menu
├── thuc-don-tuan-2026-12-28-invalid.md  # Intentionally invalid weekly menu
├── sample-validation-report.json    # Captured JSON output from openlia-schema
├── validate_menu.py                 # Example workspace script calling openlia-schema
└── README.md                        # Unbound documentation file
```

## Try It Locally

Inside a running OpenLia deployment (where `openlia-schema` and `schematter` are on `PATH`), copy this directory under `/opt/data/workspace/family-menu-plan` and run:

```bash
# Inspect registries and verify every schema compiles
openlia-schema doctor family-menu-plan

# Resolve the schema for a prospective document before creating it
openlia-schema resolve family-menu-plan/thuc-don-tuan-2027-01-04.md --json

# Validate a valid document (exit code 0)
openlia-schema validate family-menu-plan/thuc-don-tuan-2026-12-21.md

# Validate the intentionally invalid document (exit code 1)
openlia-schema validate family-menu-plan/thuc-don-tuan-2026-12-28-invalid.md --json

# Validate the entire project recursively (exit code 1 because one file is invalid)
openlia-schema validate --recursive family-menu-plan
```

From a local OpenLia repository checkout, you can run the bundled CLI directly against this directory:

```bash
OPENLIA_SCHEMATTER_BINARY="$PWD/.artifacts/schematter/0.2.0/bin/schematter" \
  bun packages/workspace-ui/dist/openlia-schema.js \
  validate --recursive . \
  --workspace-root "$PWD/examples/workspace-schemas/family-menu-plan"
```

## Workspace Script Integration

`validate_menu.py` shows how any workspace script can invoke `openlia-schema validate <path> --json` and react cleanly to exit codes `0` (valid/unbound), `1` (violations), and `2` (configuration or execution error):

```bash
python3 examples/workspace-schemas/family-menu-plan/validate_menu.py thuc-don-tuan-2026-12-21.md
python3 examples/workspace-schemas/family-menu-plan/validate_menu.py thuc-don-tuan-2026-12-28-invalid.md
```

See [sample-validation-report.json](./sample-validation-report.json) for the exact structured JSON diagnostic report produced for `thuc-don-tuan-2026-12-28-invalid.md`.
