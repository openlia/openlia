#!/usr/bin/env python3
"""Install the checksum-pinned upstream schematter CLI binary.

Uses only Python's standard library. Verifies the SHA-256 digest recorded in
release/manifest.json before extracting or executing the binary.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request


TARGETS = {
    ("linux", "x86_64"): ("x86_64-unknown-linux-gnu", "linux_x86_64_sha256"),
    ("linux", "amd64"): ("x86_64-unknown-linux-gnu", "linux_x86_64_sha256"),
    ("linux", "aarch64"): ("aarch64-unknown-linux-gnu", "linux_aarch64_sha256"),
    ("linux", "arm64"): ("aarch64-unknown-linux-gnu", "linux_aarch64_sha256"),
    ("darwin", "x86_64"): ("x86_64-apple-darwin", "darwin_x86_64_sha256"),
    ("darwin", "amd64"): ("x86_64-apple-darwin", "darwin_x86_64_sha256"),
    ("darwin", "arm64"): ("aarch64-apple-darwin", "darwin_aarch64_sha256"),
    ("darwin", "aarch64"): ("aarch64-apple-darwin", "darwin_aarch64_sha256"),
}


def load_pin(manifest: Path) -> dict:
    pin = json.loads(manifest.read_text(encoding="utf-8"))["schematter"]
    version = pin.get("version", "")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("schematter version must be an exact X.Y.Z release")
    return pin


def select_target(pin: dict, os_name: str | None = None, arch: str | None = None) -> tuple[str, str, str]:
    sys_name = (os_name or platform.system()).lower()
    machine = (arch or platform.machine()).lower()
    pair = TARGETS.get((sys_name, machine))
    if pair is None:
        raise ValueError(f"unsupported schematter platform: {sys_name}/{machine}")
    triple, sha_key = pair
    sha = pin.get(sha_key, "")
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ValueError(f"schematter SHA-256 missing or invalid for {sha_key}")
    url = (
        f"https://github.com/iwe-org/schematter/releases/download/"
        f"schematter-v{pin['version']}/schematter-v{pin['version']}-{triple}.tar.gz"
    )
    return triple, url, sha


def digest(path: Path) -> str:
    sha = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def extract_binary(archive: Path, destination: Path, expected_sha: str) -> Path:
    observed_sha = digest(archive)
    if observed_sha != expected_sha:
        raise ValueError(
            f"schematter archive SHA-256 mismatch: expected {expected_sha}, got {observed_sha}"
        )
    extracted: Path | None = None
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar.getmembers():
            rel = PurePosixPath(member.name)
            if rel.is_absolute() or ".." in rel.parts or not rel.parts:
                raise ValueError(f"unsafe archive path: {member.name}")
            if not member.isfile():
                raise ValueError(f"unexpected non-file entry in schematter archive: {member.name}")
            if rel.name != "schematter" or len(rel.parts) != 1:
                raise ValueError(f"unexpected archive member: {member.name}")
            source = tar.extractfile(member)
            if source is None:
                raise ValueError("missing schematter binary payload")
            target = destination / "schematter"
            with source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o755)
            extracted = target
    if extracted is None:
        raise ValueError("schematter binary was not found in archive")
    return extracted


def verify_binary(binary: Path, version: str) -> dict:
    observed = subprocess.check_output([str(binary), "--version"], text=True, timeout=10).strip()
    if version not in observed:
        raise ValueError(f"schematter version mismatch: expected {version}, got {observed!r}")
    with tempfile.TemporaryDirectory(prefix="schematter-pin-check-") as temp:
        root = Path(temp)
        schema = root / "note.yaml"
        schema.write_text(
            "$schema: https://document-schema.org/draft/2026-06/schema\n"
            "frontmatter:\n"
            "  type: object\n"
            "  required: [title]\n"
            "  properties:\n"
            "    title: { type: string }\n",
            encoding="utf-8",
        )
        ok = subprocess.run(
            [str(binary), "validate", "--schema", str(schema), "-f", "json"],
            input="---\ntitle: Hello\n---\n\n# Hello\n",
            text=True,
            capture_output=True,
            timeout=10,
            check=False,
        )
        if ok.returncode != 0 or json.loads(ok.stdout) != []:
            raise ValueError(f"schematter valid-doc smoke failed: rc={ok.returncode} out={ok.stdout!r} err={ok.stderr!r}")
        bad = subprocess.run(
            [str(binary), "validate", "--schema", str(schema), "-f", "json"],
            input="# Missing frontmatter\n",
            text=True,
            capture_output=True,
            timeout=10,
            check=False,
        )
        if bad.returncode != 1 or not json.loads(bad.stdout):
            raise ValueError(f"schematter invalid-doc smoke failed: rc={bad.returncode}")
    return {"version": observed, "binary_sha256": digest(binary), "smoke": "passed"}


def install(
    manifest: Path,
    prefix: Path,
    archive: Path | None = None,
    os_name: str | None = None,
    arch: str | None = None,
) -> dict:
    pin = load_pin(manifest)
    triple, url, expected_sha = select_target(pin, os_name=os_name, arch=arch)
    prefix = Path(os.path.abspath(prefix))
    if prefix in (Path("/"), Path("/usr"), Path("/usr/local")) or any(c.isspace() for c in str(prefix)):
        raise ValueError("choose a dedicated versioned installation prefix without whitespace")
    binary = prefix / "bin" / "schematter"
    info_path = prefix / "share" / "openlia" / "schematter-info.json"
    if prefix.exists() or prefix.is_symlink():
        if prefix.is_symlink() or not info_path.is_file() or not binary.is_file():
            raise ValueError("existing installation prefix is not managed; refusing to overwrite it")
        info = json.loads(info_path.read_text(encoding="utf-8"))
        if (
            info.get("version") != pin["version"]
            or info.get("target") != triple
            or info.get("archive_sha256") != expected_sha
            or info.get("binary_sha256") != digest(binary)
        ):
            raise ValueError("existing schematter installation differs or is corrupt; remove prefix and retry")
        return {**verify_binary(binary, pin["version"]), "prefix": str(prefix), "target": triple, "archive_sha256": expected_sha}

    prefix.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".schematter-install-", dir=prefix.parent) as temp:
        work = Path(temp)
        tarball = work / "schematter.tar.gz"
        if archive is not None:
            shutil.copyfile(archive, tarball)
        else:
            with urllib.request.urlopen(url, timeout=60) as response, tarball.open("wb") as output:
                shutil.copyfileobj(response, output)
        extracted = extract_binary(tarball, work, expected_sha)
        verified = verify_binary(extracted, pin["version"])
        stage = work / "stage"
        (stage / "bin").mkdir(parents=True)
        shutil.copyfile(extracted, stage / "bin" / "schematter")
        (stage / "bin" / "schematter").chmod(0o755)
        meta = stage / "share" / "openlia"
        meta.mkdir(parents=True)
        info = {
            **verified,
            "version": pin["version"],
            "target": triple,
            "source_url": url,
            "archive_sha256": expected_sha,
            "license": "Apache-2.0",
        }
        (meta / "schematter-info.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
        prefix.mkdir(mode=0o755)
        for entry in stage.iterdir():
            entry.rename(prefix / entry.name)
    return {**verified, "prefix": str(prefix), "target": triple, "archive_sha256": expected_sha}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=Path(__file__).resolve().parents[1] / "release/manifest.json")
    parser.add_argument("--prefix", type=Path, required=True)
    parser.add_argument("--archive", type=Path, help="optional offline tarball, still checksum-verified")
    args = parser.parse_args()
    print(json.dumps(install(args.manifest, args.prefix, args.archive), indent=2))


if __name__ == "__main__":
    main()
