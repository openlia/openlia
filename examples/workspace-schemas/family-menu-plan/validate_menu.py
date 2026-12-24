#!/usr/bin/env python3
"""Example workspace script that validates Markdown documents via openlia-schema."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def resolve_cli_command(workspace_root: Path) -> list[str]:
    """Return the openlia-schema command to invoke."""
    override = os.environ.get("OPENLIA_SCHEMA_BIN")
    if override:
        return [override]

    installed = shutil.which("openlia-schema")
    if installed:
        return [installed]

    # Fallback when running directly inside the OpenLia repository checkout.
    repo_bundle = workspace_root.parents[2] / "packages/workspace-ui/dist/openlia-schema.js"
    if repo_bundle.exists():
        return ["bun", str(repo_bundle)]

    raise RuntimeError(
        "Could not locate openlia-schema. Install it on PATH or set OPENLIA_SCHEMA_BIN."
    )


def validate_document(document_path: str, workspace_root: Path) -> int:
    cmd = [
        *resolve_cli_command(workspace_root),
        "validate",
        document_path,
        "--workspace-root",
        str(workspace_root),
        "--json",
    ]
    completed = subprocess.run(cmd, capture_output=True, text=True, check=False)

    if completed.stdout.strip():
        payload = json.loads(completed.stdout)
    else:
        print(completed.stderr or "openlia-schema produced no JSON output", file=sys.stderr)
        return 2

    status = payload.get("status", "error")
    print(f"Document: {payload.get('path', document_path)}")
    print(f"Status:   {status}")

    schema_info = payload.get("schema")
    if isinstance(schema_info, dict) and schema_info.get("id"):
        print(f"Schema:   {schema_info['id']} ({schema_info.get('path')})")

    if status == "valid":
        print("Result:   OK — document satisfies its Workspace Schema.")
    elif status == "unbound":
        print("Result:   Unbound — no schema matches this path.")
    elif status == "invalid":
        violations = payload.get("violations", [])
        print(f"Result:   {len(violations)} validation violation(s):")
        for idx, violation in enumerate(violations, start=1):
            location = " > ".join(violation.get("breadcrumb") or []) or "document"
            print(f"  {idx}. [{location}] {violation.get('message')}")
            if violation.get("hint"):
                print(f"     Hint: {violation['hint']}")
    else:
        err = payload.get("error") or {}
        print(f"Error:    [{err.get('code', 'unknown')}] {err.get('message', 'Validation failed')}")

    return completed.returncode


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("Usage: python3 validate_menu.py <relative-markdown-path>", file=sys.stderr)
        return 2

    workspace_root = Path(__file__).resolve().parent
    return validate_document(argv[1], workspace_root)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
