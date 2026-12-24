import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import textwrap
import types
from pathlib import Path
from unittest import mock

# Add docker/ directory to sys.path so openlia_schema_hook can be imported directly
REPO_ROOT = Path(__file__).resolve().parent.parent
DOCKER_DIR = str(REPO_ROOT / "docker")
if DOCKER_DIR not in sys.path:
    sys.path.insert(0, DOCKER_DIR)

import openlia_schema_hook as hook


def _find_real_openlia_schema() -> tuple[str | None, str | None]:
    """Return (openlia_schema_cmd, schematter_bin) if built locally for real integration checks."""
    cli_js = REPO_ROOT / "packages" / "workspace-ui" / "dist" / "openlia-schema.js"
    bun_bin = shutil.which("bun")
    schematter_env = os.environ.get("OPENLIA_SCHEMATTER_BINARY", "").strip()
    local_schematter = REPO_ROOT / ".artifacts" / "schematter" / "0.2.0" / "bin" / "schematter"

    schematter_bin = None
    if schematter_env and os.path.isfile(schematter_env):
        schematter_bin = schematter_env
    elif local_schematter.is_file():
        schematter_bin = str(local_schematter)
    elif shutil.which("schematter"):
        schematter_bin = shutil.which("schematter")

    if cli_js.is_file() and bun_bin and schematter_bin:
        return f"{bun_bin} {cli_js}", schematter_bin
    return None, None


def _write_fake_cli(script_path: Path, body: str) -> str:
    script_path.write_text(
        f"#!{sys.executable}\n{textwrap.dedent(body)}\n",
        encoding="utf-8",
    )
    script_path.chmod(script_path.stat().st_mode | stat.S_IXUSR)
    return str(script_path)


def _setup_workspace_with_registry(root: Path) -> Path:
    docs_dir = root / "notes"
    openlia_dir = docs_dir / ".openlia"
    schemas_dir = openlia_dir / "schemas"
    schemas_dir.mkdir(parents=True, exist_ok=True)

    (openlia_dir / "schemas.toml").write_text(
        textwrap.dedent(
            """\
            version = 1

            [schemas.meeting-note]
            match = ["*.md"]
            schema = "schemas/meeting-note.yaml"
            """
        ),
        encoding="utf-8",
    )
    (schemas_dir / "meeting-note.yaml").write_text(
        textwrap.dedent(
            """\
            $schema: https://document-schema.org/draft/2026-06/schema
            description: Structured meeting note.
            frontmatter:
              type: object
              required: [date, attendees]
              properties:
                date:
                  type: string
                attendees:
                  type: array
                  minItems: 1
                  items:
                    type: string
            sections:
              - header:
                  minLength: 3
                minContains: 1
                maxContains: 1
                sections:
                  - header:
                      const: Action Items
                    minContains: 1
                    maxContains: 1
                    blocks:
                      - type: bullet-list
                        minContains: 1
            """
        ),
        encoding="utf-8",
    )
    return docs_dir


def _with_env(updates: dict[str, str | None]):
    class _EnvCtx:
        def __enter__(self):
            self.saved = {k: os.environ.get(k) for k in updates}
            for k, v in updates.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

        def __exit__(self, exc_type, exc, tb):
            for k, v in self.saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    return _EnvCtx()


def test_fast_path_skips_subprocess():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        (root / "plain").mkdir(parents=True)
        (root / "plain" / "draft.md").write_text("# Draft\n", encoding="utf-8")
        (root / "plain" / "script.py").write_text("print('hi')\n", encoding="utf-8")
        (root / ".openlia").mkdir(parents=True)
        (root / ".openlia" / "README.md").write_text("# Internal\n", encoding="utf-8")
        outside = Path(tmp) / "outside.md"
        outside.write_text("# Outside\n", encoding="utf-8")

        fake_bin = _write_fake_cli(
            Path(tmp) / "fake-schema",
            "import sys; sys.exit(99)",
        )

        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": fake_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            with mock.patch.object(subprocess, "run") as mock_run:
                # 1. No ancestor .openlia/schemas.toml
                res = hook.maybe_append_schema_alert(
                    "write_file",
                    {"path": str(root / "plain" / "draft.md")},
                    '{"status": "ok"}',
                )
                assert res == '{"status": "ok"}'

                # 2. Non-Markdown file
                res = hook.maybe_append_schema_alert(
                    "write_file",
                    {"path": str(root / "plain" / "script.py")},
                    '{"status": "ok"}',
                )
                assert res == '{"status": "ok"}'

                # 3. File inside .openlia/
                res = hook.maybe_append_schema_alert(
                    "write_file",
                    {"path": str(root / ".openlia" / "README.md")},
                    '{"status": "ok"}',
                )
                assert res == '{"status": "ok"}'

                # 4. File outside workspace root
                res = hook.maybe_append_schema_alert(
                    "write_file",
                    {"path": str(outside)},
                    '{"status": "ok"}',
                )
                assert res == '{"status": "ok"}'

                assert mock_run.call_count == 0


def test_failed_write_results_do_not_validate():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        bad_doc = docs_dir / "bad.md"
        bad_doc.write_text("# Incomplete\n", encoding="utf-8")

        fake_bin = _write_fake_cli(
            Path(tmp) / "fake-schema",
            "import sys; sys.exit(99)",
        )
        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": fake_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            with mock.patch.object(subprocess, "run") as mock_run:
                for failed_output in (
                    '{"error": "permission denied"}',
                    '{"success": false, "message": "disk full"}',
                    '{"status": "failed"}',
                    "Error: could not open file",
                ):
                    out = hook.maybe_append_schema_alert(
                        "write_file",
                        {"path": str(bad_doc)},
                        failed_output,
                    )
                    assert out == failed_output
                assert mock_run.call_count == 0


def test_invalid_alert_json_and_plaintext_and_v4a_patch():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        doc_a = docs_dir / "a.md"
        doc_b = docs_dir / "b.md"
        doc_valid = docs_dir / "valid.md"
        doc_a.write_text("# Missing Frontmatter\n", encoding="utf-8")
        doc_b.write_text("# Also Missing\n", encoding="utf-8")
        doc_valid.write_text(
            "---\ndate: '2026-12-24'\nattendees:\n  - Alice\n---\n\n# Sync\n\n## Action Items\n\n- Ship hook\n",
            encoding="utf-8",
        )

        fake_bin = _write_fake_cli(
            Path(tmp) / "fake-schema",
            """
            import json, sys
            rel = sys.argv[2]
            if rel.endswith("valid.md"):
                print(json.dumps({"path": rel, "status": "valid", "violations": []}))
                sys.exit(0)
            print(json.dumps({
                "path": rel,
                "status": "invalid",
                "schema": {"id": "meeting-note"},
                "violations": [{
                    "keyword": "required",
                    "documentPath": "frontmatter",
                    "schemaPath": "#/frontmatter/required",
                    "message": "missing required property 'date'",
                    "hint": "Add a date field to YAML frontmatter."
                }]
            }))
            sys.exit(1)
            """,
        )

        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": fake_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            # Valid write: untouched
            ok_json = '{"path": "notes/valid.md", "bytes": 92}'
            assert (
                hook.maybe_append_schema_alert(
                    "write_file", {"path": str(doc_valid)}, ok_json
                )
                == ok_json
            )

            # Invalid write with JSON result: injects schema_validation
            out_json = hook.maybe_append_schema_alert(
                "write_file",
                {"path": str(doc_a)},
                '{"path": "notes/a.md", "bytes": 22}',
            )
            parsed = json.loads(out_json)
            assert parsed["path"] == "notes/a.md"
            assert parsed["schema_validation"]["status"] == "invalid"
            assert len(parsed["schema_validation"]["alerts"]) == 1
            alert = parsed["schema_validation"]["alerts"][0]
            assert alert["path"] == "notes/a.md"
            assert alert["violation_count"] == 1
            assert alert["violations"][0]["documentPath"] == "frontmatter"
            assert "openlia-schema validate notes/a.md --json" in alert["guidance"]

            # Multi-file V4A patch with plain-text output: appends [OPENLIA SCHEMA ALERT]
            v4a_patch = textwrap.dedent(
                f"""\
                *** Begin Patch
                *** Update File: {doc_a}
                @@
                -# Old
                +# Missing Frontmatter
                *** Add File: {doc_b}
                +# Also Missing
                *** Update File: {doc_valid}
                @@
                -old
                +new
                *** End Patch
                """
            )
            out_text = hook.maybe_append_schema_alert(
                "patch",
                {"mode": "patch", "patch": v4a_patch},
                "Patched 3 files successfully.",
            )
            assert out_text.startswith("Patched 3 files successfully.\n")
            assert "[OPENLIA SCHEMA ALERT]" in out_text
            assert "notes/a.md (schema: meeting-note): 1 violation(s)" in out_text
            assert "notes/b.md (schema: meeting-note): 1 violation(s)" in out_text
            assert "notes/valid.md" not in out_text


def test_config_error_alert_status_error():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        doc = docs_dir / "note.md"
        doc.write_text("# Note\n", encoding="utf-8")

        fake_bin = _write_fake_cli(
            Path(tmp) / "fake-schema",
            """
            import json, sys
            rel = sys.argv[2]
            print(json.dumps({
                "path": rel,
                "status": "error",
                "error": {
                    "code": "ambiguous_binding",
                    "message": "Multiple schemas matched notes/note.md"
                }
            }))
            sys.exit(2)
            """,
        )
        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": fake_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            out = hook.maybe_append_schema_alert(
                "write_file", {"path": str(doc)}, '{"status": "ok"}'
            )
            parsed = json.loads(out)
            sv = parsed["schema_validation"]
            assert sv["status"] == "error"
            assert sv["alerts"][0]["error"]["code"] == "ambiguous_binding"
            assert "openlia-schema doctor" in sv["alerts"][0]["guidance"]


def test_module_patching_and_reentrancy_guard():
    saved_modules = {
        name: sys.modules.get(name)
        for name in ("model_tools", "tools", "tools.file_tools")
    }
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        target = docs_dir / "draft.md"

        call_counter = Path(tmp) / "calls.txt"
        fake_bin = _write_fake_cli(
            Path(tmp) / "fake-schema",
            f"""
            import json, sys
            with open({str(call_counter)!r}, "a", encoding="utf-8") as fh:
                fh.write(sys.argv[2] + "\\n")
            print(json.dumps({{
                "path": sys.argv[2],
                "status": "invalid",
                "schema": {{"id": "meeting-note"}},
                "violations": [{{
                    "keyword": "required",
                    "documentPath": "frontmatter",
                    "schemaPath": "#/frontmatter",
                    "message": "missing frontmatter"
                }}]
            }}))
            sys.exit(1)
            """,
        )

        try:
            tools_pkg = types.ModuleType("tools")
            file_tools_mod = types.ModuleType("tools.file_tools")

            def write_file_tool(path: str, content: str):
                Path(path).write_text(content, encoding="utf-8")
                return json.dumps({"path": path, "written": True})

            def patch_tool(
                mode: str = "replace",
                path: str | None = None,
                old_string: str | None = None,
                new_string: str | None = None,
                replace_all: bool = False,
                patch: str | None = None,
            ):
                if path:
                    Path(path).write_text(new_string or "# Patched\n", encoding="utf-8")
                return "Patch applied"

            file_tools_mod.write_file_tool = write_file_tool
            file_tools_mod.patch_tool = patch_tool
            tools_pkg.file_tools = file_tools_mod

            model_tools_mod = types.ModuleType("model_tools")

            def handle_function_call(function_name: str, function_args: dict):
                if function_name == "write_file":
                    return file_tools_mod.write_file_tool(
                        function_args["path"], function_args["content"]
                    )
                if function_name == "patch":
                    return file_tools_mod.patch_tool(**function_args)
                return '{"ok": true}'

            model_tools_mod.handle_function_call = handle_function_call

            sys.modules["tools"] = tools_pkg
            sys.modules["tools.file_tools"] = file_tools_mod
            sys.modules["model_tools"] = model_tools_mod

            hook.install_schema_hook()
            # Idempotent reinstall
            hook.install_schema_hook()

            assert getattr(model_tools_mod.handle_function_call, "_openlia_schema_patched", False)
            assert getattr(file_tools_mod.write_file_tool, "_openlia_schema_patched", False)
            assert getattr(file_tools_mod.patch_tool, "_openlia_schema_patched", False)

            with _with_env(
                {
                    "OPENLIA_WORKSPACE_ROOT": str(root),
                    "OPENLIA_SCHEMA_BIN": fake_bin,
                    "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
                }
            ):
                # Calling via handle_function_call invokes patched write_file_tool inside:
                # re-entrancy guard must ensure validation runs ONCE, not twice.
                res = model_tools_mod.handle_function_call(
                    "write_file", {"path": str(target), "content": "# Draft\n"}
                )
                parsed = json.loads(res)
                assert parsed["written"] is True
                assert parsed["schema_validation"]["status"] == "invalid"
                assert len(call_counter.read_text(encoding="utf-8").splitlines()) == 1

                # Calling direct patch_tool (replace mode) validates once too.
                res_patch = file_tools_mod.patch_tool("replace", str(target), "# Draft", "# Still Bad")
                assert "[OPENLIA SCHEMA ALERT]" in res_patch
                assert len(call_counter.read_text(encoding="utf-8").splitlines()) == 2
        finally:
            for name, mod in saved_modules.items():
                if mod is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = mod


def test_fail_open_and_disable_toggle():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        doc = docs_dir / "note.md"
        doc.write_text("# Draft\n", encoding="utf-8")

        slow_bin = _write_fake_cli(
            Path(tmp) / "slow-schema",
            "import time; time.sleep(2); print('{}')",
        )

        # 1. Missing binary fails open
        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": "/nonexistent/openlia-schema-binary",
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            assert (
                hook.maybe_append_schema_alert(
                    "write_file", {"path": str(doc)}, '{"ok": true}'
                )
                == '{"ok": true}'
            )

        # 2. Timeout fails open without raising
        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": slow_bin,
                "OPENLIA_SCHEMA_HOOK_TIMEOUT_SECONDS": "0.1",
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            assert (
                hook.maybe_append_schema_alert(
                    "write_file", {"path": str(doc)}, '{"ok": true}'
                )
                == '{"ok": true}'
            )

        # 3. Opt-out toggle skips subprocess completely
        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": slow_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "0",
            }
        ):
            with mock.patch.object(subprocess, "run") as mock_run:
                assert (
                    hook.maybe_append_schema_alert(
                        "write_file", {"path": str(doc)}, '{"ok": true}'
                    )
                    == '{"ok": true}'
                )
                assert mock_run.call_count == 0


def test_real_openlia_schema_integration():
    cli_cmd, schematter_bin = _find_real_openlia_schema()
    require_real = os.environ.get("OPENLIA_REQUIRE_SCHEMATTER", "").strip() == "1"
    if not cli_cmd or not schematter_bin:
        if require_real:
            raise AssertionError(
                "OPENLIA_REQUIRE_SCHEMATTER=1 is set but dist/openlia-schema.js or schematter binary is missing"
            )
        print("Skipping real openlia-schema integration test (binary not available)")
        return

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "workspace"
        docs_dir = _setup_workspace_with_registry(root)
        invalid_doc = docs_dir / "bad-meeting.md"
        invalid_doc.write_text("# Quick Note\n\nNo frontmatter or action items.\n", encoding="utf-8")

        valid_doc = docs_dir / "good-meeting.md"
        valid_doc.write_text(
            textwrap.dedent(
                """\
                ---
                date: "2026-12-24"
                attendees:
                  - Alice
                  - Bob
                ---

                # Weekly Sync

                ## Action Items

                - Finalize schema hook tests
                """
            ),
            encoding="utf-8",
        )

        with _with_env(
            {
                "OPENLIA_WORKSPACE_ROOT": str(root),
                "OPENLIA_SCHEMA_BIN": cli_cmd,
                "OPENLIA_SCHEMATTER_BINARY": schematter_bin,
                "OPENLIA_SCHEMA_POST_WRITE_HOOK": "1",
            }
        ):
            # Invalid doc triggers real schematter violations
            invalid_res = hook.maybe_append_schema_alert(
                "write_file",
                {"path": str(invalid_doc)},
                '{"status": "ok", "path": "notes/bad-meeting.md"}',
            )
            parsed = json.loads(invalid_res)
            sv = parsed["schema_validation"]
            assert sv["status"] == "invalid"
            assert sv["alerts"][0]["schema"]["id"] == "meeting-note"
            assert sv["alerts"][0]["violation_count"] >= 1

            # Valid doc passes cleanly with zero modification
            valid_raw = '{"status": "ok", "path": "notes/good-meeting.md"}'
            valid_res = hook.maybe_append_schema_alert(
                "write_file",
                {"path": str(valid_doc)},
                valid_raw,
            )
            assert valid_res == valid_raw

            # Unbound doc under an ancestor registry passes cleanly with zero modification
            unbound_dir = docs_dir / "scratch"
            unbound_dir.mkdir(parents=True, exist_ok=True)
            unbound_doc = unbound_dir / "freeform.md"
            unbound_doc.write_text("# Freeform Scratchpad\n", encoding="utf-8")
            unbound_raw = '{"status": "ok", "path": "notes/scratch/freeform.md"}'
            assert (
                hook.maybe_append_schema_alert(
                    "write_file",
                    {"path": str(unbound_doc)},
                    unbound_raw,
                )
                == unbound_raw
            )

            # Broken registry (exit 2) surfaces status "error" with doctor guidance
            (docs_dir / ".openlia" / "schemas.toml").write_text(
                "version = 99\n", encoding="utf-8"
            )
            err_res = hook.maybe_append_schema_alert(
                "write_file",
                {"path": str(valid_doc)},
                valid_raw,
            )
            err_parsed = json.loads(err_res)
            assert err_parsed["schema_validation"]["status"] == "error"
            assert "openlia-schema doctor" in err_parsed["schema_validation"]["alerts"][0]["guidance"]


if __name__ == "__main__":
    test_fast_path_skips_subprocess()
    test_failed_write_results_do_not_validate()
    test_invalid_alert_json_and_plaintext_and_v4a_patch()
    test_config_error_alert_status_error()
    test_module_patching_and_reentrancy_guard()
    test_fail_open_and_disable_toggle()
    test_real_openlia_schema_integration()
    print("All Python schema hook tests passed successfully!")
