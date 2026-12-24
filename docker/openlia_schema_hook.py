"""
OpenLia Advisory Post-Write Workspace Schema Hook

Non-blocking runtime hook for Hermes Agent file-write tools (`write_file`, `patch`).
After a Markdown file inside OPENLIA_WORKSPACE_ROOT is written or patched:
- Never blocks or reverts the file write (drafts always save).
- Zero subprocess overhead when no ancestor `.openlia/schemas.toml` exists.
- Runs `openlia-schema validate <relpath> --json` and attaches a concise
  advisory alert to the tool result ONLY when validation reports `invalid`
  (exit 1) or `error` (exit 2).
- Fails open on missing binary, timeout, or unexpected errors.
"""

from __future__ import annotations

import functools
import json
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

_STATE = threading.local()
_MAX_VIOLATIONS_IN_ALERT = 10
_V4A_FILE_RE = re.compile(r"^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+?)\s*$", re.MULTILINE)


def is_hook_enabled() -> bool:
    raw = os.environ.get("OPENLIA_SCHEMA_POST_WRITE_HOOK", "1").strip().lower()
    return raw not in {"0", "false", "off", "no"}


def get_workspace_root() -> Path:
    raw = os.environ.get("OPENLIA_WORKSPACE_ROOT", "/opt/data/workspace").strip()
    return Path(raw or "/opt/data/workspace")


def get_timeout_seconds() -> float:
    raw = os.environ.get("OPENLIA_SCHEMA_HOOK_TIMEOUT_SECONDS", "5").strip()
    try:
        val = float(raw)
        return val if val > 0 else 5.0
    except ValueError:
        return 5.0


def resolve_openlia_schema_cmd() -> list[str] | None:
    override = os.environ.get("OPENLIA_SCHEMA_BIN", "").strip()
    if override:
        parts = [p for p in override.split() if p]
        if parts and (os.path.isfile(parts[0]) or shutil.which(parts[0])):
            return parts
        return None

    default_bin = "/usr/local/bin/openlia-schema"
    if os.path.isfile(default_bin) and os.access(default_bin, os.X_OK):
        return [default_bin]

    found = shutil.which("openlia-schema")
    if found:
        return [found]

    return None


def _normalize_workspace_markdown_path(
    raw_path: str,
    workspace_root: Path,
) -> tuple[str, Path] | None:
    if not isinstance(raw_path, str):
        return None
    cleaned = raw_path.strip()
    if not cleaned or "\x00" in cleaned:
        return None

    try:
        root_real = workspace_root.resolve(strict=False)
    except OSError:
        return None

    candidate = Path(cleaned)
    if not candidate.is_absolute():
        cwd = Path.cwd().resolve(strict=False)
        try:
            cwd.relative_to(root_real)
            base = cwd
        except ValueError:
            base = root_real
        candidate = base / candidate

    try:
        resolved = candidate.resolve(strict=False)
        rel = resolved.relative_to(root_real)
    except (OSError, ValueError):
        return None

    rel_posix = rel.as_posix()
    if not rel_posix or rel_posix == ".":
        return None
    if not rel_posix.lower().endswith(".md"):
        return None
    if ".openlia" in rel.parts:
        return None

    return rel_posix, resolved


def extract_written_markdown_paths(
    tool_name: str,
    args: dict[str, Any] | None,
    workspace_root: Path,
) -> list[tuple[str, Path]]:
    """Return deduplicated (relative_posix_path, abs_path) pairs for written Markdown docs."""
    if tool_name not in {"write_file", "patch"} or not isinstance(args, dict):
        return []

    raw_paths: list[str] = []
    for key in ("path", "file_path"):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            raw_paths.append(val)

    if tool_name == "patch":
        patch_text = args.get("patch")
        if isinstance(patch_text, str) and patch_text:
            for match in _V4A_FILE_RE.finditer(patch_text):
                raw_paths.append(match.group(1))

    seen: set[str] = set()
    results: list[tuple[str, Path]] = []
    for raw in raw_paths:
        normalized = _normalize_workspace_markdown_path(raw, workspace_root)
        if normalized is None:
            continue
        rel_posix, abs_path = normalized
        if rel_posix not in seen:
            seen.add(rel_posix)
            results.append((rel_posix, abs_path))
    return results


def has_ancestor_registry(abs_doc_path: Path, workspace_root: Path) -> bool:
    """Fast filesystem check for any ancestor `.openlia/schemas.toml` up to workspace_root."""
    try:
        root_real = workspace_root.resolve(strict=False)
        current = abs_doc_path.parent.resolve(strict=False)
        current.relative_to(root_real)
    except (OSError, ValueError):
        return False

    while True:
        registry = current / ".openlia" / "schemas.toml"
        if registry.is_file():
            return True
        if current == root_real:
            return False
        parent = current.parent
        if parent == current:
            return False
        current = parent


def _result_indicates_write_failure(tool_result: Any) -> bool:
    if not isinstance(tool_result, str):
        return True
    stripped = tool_result.strip()
    if not stripped:
        return False
    if stripped.lower().startswith("error:"):
        return True
    if stripped.startswith("{"):
        try:
            parsed = json.loads(stripped)
        except Exception:
            return False
        if isinstance(parsed, dict):
            if parsed.get("error"):
                return True
            if parsed.get("success") is False or parsed.get("ok") is False:
                return True
            status = str(parsed.get("status", "")).lower()
            if status in {"error", "failed", "denied", "blocked"}:
                return True
    return False


def _format_alert_entry(payload: dict[str, Any], rel_path: str) -> dict[str, Any] | None:
    status = payload.get("status")
    if status == "invalid":
        raw_violations = payload.get("violations")
        violations_list = raw_violations if isinstance(raw_violations, list) else []
        compact_violations = []
        for item in violations_list[:_MAX_VIOLATIONS_IN_ALERT]:
            if not isinstance(item, dict):
                continue
            entry: dict[str, Any] = {
                "keyword": item.get("keyword", ""),
                "documentPath": item.get("documentPath", ""),
                "schemaPath": item.get("schemaPath", ""),
                "message": item.get("message", ""),
            }
            if item.get("hint"):
                entry["hint"] = item["hint"]
            compact_violations.append(entry)

        alert: dict[str, Any] = {
            "path": payload.get("path", rel_path),
            "status": "invalid",
            "violation_count": len(violations_list),
            "violations": compact_violations,
            "guidance": (
                f"Fix these Workspace Schema violations and re-run "
                f"`openlia-schema validate {rel_path} --json`. "
                "Never fabricate missing facts or edit the schema to bypass validation."
            ),
        }
        if isinstance(payload.get("schema"), dict):
            alert["schema"] = payload["schema"]
        if len(violations_list) > _MAX_VIOLATIONS_IN_ALERT:
            alert["truncated_violations"] = len(violations_list) - _MAX_VIOLATIONS_IN_ALERT
        return alert

    if status == "error":
        err = payload.get("error") if isinstance(payload.get("error"), dict) else {}
        return {
            "path": payload.get("path", rel_path),
            "status": "error",
            "error": {
                "code": err.get("code", "unknown"),
                "message": err.get("message", "Schema validation failed."),
            },
            "guidance": (
                "Report this Workspace Schema configuration or validation error to the user "
                "(use `openlia-schema doctor` to diagnose). Do not modify schemas to bypass it."
            ),
        }

    return None


def run_advisory_validation(
    targets: list[tuple[str, Path]],
    workspace_root: Path,
) -> list[dict[str, Any]]:
    """Validate targets that have an ancestor registry and return only invalid/error alerts."""
    candidate_paths = [
        (rel_path, abs_path)
        for rel_path, abs_path in targets
        if abs_path.is_file() and has_ancestor_registry(abs_path, workspace_root)
    ]
    if not candidate_paths:
        return []

    cmd_prefix = resolve_openlia_schema_cmd()
    if not cmd_prefix:
        return []

    timeout = get_timeout_seconds()
    alerts: list[dict[str, Any]] = []
    for rel_path, _ in candidate_paths:
        try:
            completed = subprocess.run(
                [
                    *cmd_prefix,
                    "validate",
                    rel_path,
                    "--workspace-root",
                    str(workspace_root),
                    "--json",
                ],
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
            if not completed.stdout or not completed.stdout.strip():
                continue
            payload = json.loads(completed.stdout)
            if not isinstance(payload, dict):
                continue
            entry = _format_alert_entry(payload, rel_path)
            if entry is not None:
                alerts.append(entry)
        except Exception:
            # Advisory only: never fail or block the file write.
            continue
    return alerts


def attach_schema_alerts(tool_result: Any, alerts: list[dict[str, Any]]) -> Any:
    """Attach advisory schema alerts to a JSON-dict or plain-text tool result."""
    if not alerts or not isinstance(tool_result, str):
        return tool_result

    overall_status = (
        "error" if any(a.get("status") == "error" for a in alerts) else "invalid"
    )
    summary_payload: dict[str, Any] = {
        "status": overall_status,
        "alerts": alerts,
    }

    stripped = tool_result.strip()
    if stripped.startswith("{"):
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                parsed["schema_validation"] = summary_payload
                return json.dumps(parsed, ensure_ascii=False)
        except Exception:
            pass

    lines = ["", "[OPENLIA SCHEMA ALERT]"]
    for alert in alerts:
        path = alert.get("path", "")
        if alert.get("status") == "invalid":
            count = alert.get("violation_count", len(alert.get("violations", [])))
            schema_info = alert.get("schema") or {}
            schema_id = schema_info.get("id", "unknown")
            lines.append(f"- {path} (schema: {schema_id}): {count} violation(s)")
            for v in alert.get("violations", []):
                loc = v.get("documentPath") or "document"
                msg = v.get("message", "")
                lines.append(f"  * [{loc}] {msg}")
                if v.get("hint"):
                    lines.append(f"    Guidance: {v['hint']}")
            lines.append(f"  Action: {alert.get('guidance', '')}")
        else:
            err = alert.get("error") or {}
            lines.append(
                f"- {path}: schema error [{err.get('code', 'unknown')}] {err.get('message', '')}"
            )
            lines.append(f"  Action: {alert.get('guidance', '')}")
    return tool_result + "\n".join(lines)


def maybe_append_schema_alert(
    tool_name: str,
    args: dict[str, Any] | None,
    tool_result: Any,
) -> Any:
    """Entry point invoked immediately after a file write/patch tool completes."""
    try:
        if not is_hook_enabled():
            return tool_result
        if _result_indicates_write_failure(tool_result):
            return tool_result
        workspace_root = get_workspace_root()
        targets = extract_written_markdown_paths(tool_name, args, workspace_root)
        if not targets:
            return tool_result
        alerts = run_advisory_validation(targets, workspace_root)
        return attach_schema_alerts(tool_result, alerts)
    except Exception:
        return tool_result


def _patch_handle_function_call(module: Any) -> bool:
    fn = getattr(module, "handle_function_call", None)
    if fn is None or getattr(fn, "_openlia_schema_patched", False):
        return bool(fn is not None and getattr(fn, "_openlia_schema_patched", False))

    @functools.wraps(fn)
    def patched_handle_function_call(function_name: str, function_args: Any, *args, **kwargs):
        if getattr(_STATE, "in_hook", False):
            return fn(function_name, function_args, *args, **kwargs)
        _STATE.in_hook = True
        try:
            result = fn(function_name, function_args, *args, **kwargs)
            if function_name in {"write_file", "patch"}:
                parsed_args = function_args
                if isinstance(parsed_args, str):
                    try:
                        parsed_args = json.loads(parsed_args)
                    except Exception:
                        parsed_args = None
                return maybe_append_schema_alert(function_name, parsed_args, result)
            return result
        finally:
            _STATE.in_hook = False

    patched_handle_function_call._openlia_schema_patched = True
    module.handle_function_call = patched_handle_function_call
    return True


def _patch_file_tools_module(module: Any) -> bool:
    patched_any = False

    write_fn = getattr(module, "write_file_tool", None)
    if write_fn is not None and not getattr(write_fn, "_openlia_schema_patched", False):
        @functools.wraps(write_fn)
        def patched_write_file_tool(path: str, content: str, *args, **kwargs):
            if getattr(_STATE, "in_hook", False):
                return write_fn(path, content, *args, **kwargs)
            _STATE.in_hook = True
            try:
                result = write_fn(path, content, *args, **kwargs)
                return maybe_append_schema_alert("write_file", {"path": path}, result)
            finally:
                _STATE.in_hook = False

        patched_write_file_tool._openlia_schema_patched = True
        module.write_file_tool = patched_write_file_tool
        patched_any = True

    patch_fn = getattr(module, "patch_tool", None)
    if patch_fn is not None and not getattr(patch_fn, "_openlia_schema_patched", False):
        @functools.wraps(patch_fn)
        def patched_patch_tool(*args, **kwargs):
            if getattr(_STATE, "in_hook", False):
                return patch_fn(*args, **kwargs)
            _STATE.in_hook = True
            try:
                result = patch_fn(*args, **kwargs)
                extracted: dict[str, Any] = dict(kwargs)
                # Positional signature: (mode="replace", path=None, old_string=None, new_string=None, replace_all=False, patch=None, ...)
                if len(args) >= 2 and "path" not in extracted and isinstance(args[1], str):
                    extracted["path"] = args[1]
                if len(args) >= 6 and "patch" not in extracted and isinstance(args[5], str):
                    extracted["patch"] = args[5]
                return maybe_append_schema_alert("patch", extracted, result)
            finally:
                _STATE.in_hook = False

        patched_patch_tool._openlia_schema_patched = True
        module.patch_tool = patched_patch_tool
        patched_any = True

    return patched_any


def install_schema_hook() -> None:
    """Install non-blocking advisory post-write schema validation hooks into Hermes."""
    try:
        import model_tools

        _patch_handle_function_call(model_tools)
    except Exception:
        pass

    for mod_name in ("tools.file_tools", "tools.builtin.files"):
        try:
            module = __import__(mod_name, fromlist=["write_file_tool", "patch_tool"])
            _patch_file_tools_module(module)
        except Exception:
            pass
