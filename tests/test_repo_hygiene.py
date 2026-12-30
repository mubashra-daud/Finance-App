"""Repository hygiene, path audit, codec audit, and legal/compliance checks."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

LOCAL_PATH_PATTERN = re.compile(
    r"([A-Za-z]:\\Users\\|/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/|C:\\msys64\\)"
)

BINARY_EXTENSIONS = {".png", ".jpg", ".jpeg", ".ico", ".webp", ".woff2"}


def _tracked_files() -> list[Path]:
    result = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    paths = []
    for line in result.stdout.splitlines():
        p = ROOT / line
        if p.is_file():
            paths.append(p)
    return paths


def test_required_legal_and_security_files_exist():
    assert (ROOT / "LICENSE").is_file()
    assert (ROOT / "THIRD_PARTY_LICENSES.md").is_file()
    assert (ROOT / "SECURITY.md").is_file()
    assert (ROOT / ".env.example").is_file()
    assert (ROOT / ".gitattributes").is_file()
    assert (ROOT / "frontend" / "app" / "icon.png").is_file()
    assert (ROOT / "frontend" / "app" / "favicon.ico").is_file()
    assert (ROOT / "frontend" / "public" / "icon-192.png").is_file()


def test_no_forbidden_artifacts_tracked():
    for p in _tracked_files():
        rel = p.relative_to(ROOT).as_posix()
        assert not rel.startswith(".venv"), f"Virtualenv tracked in git: {rel}"
        assert not rel.endswith(".err"), f"Error log tracked in git: {rel}"
        assert not rel.endswith(".db"), f"Database file tracked in git: {rel}"
        assert rel != "frontend/page.html", "Stale HTML dump tracked in git"


def test_all_text_files_are_clean_utf8_without_bom_or_nul():
    for p in _tracked_files():
        if p.suffix.lower() in BINARY_EXTENSIONS:
            continue
        raw = p.read_bytes()
        rel = p.relative_to(ROOT).as_posix()
        assert b"\x00" not in raw, f"NUL byte (possible UTF-16 encoding) in {rel}"
        assert not raw.startswith(b"\xef\xbb\xbf"), f"UTF-8 BOM found in {rel}"
        assert not raw.startswith(b"\xff\xfe"), f"UTF-16LE BOM found in {rel}"
        assert not raw.startswith(b"\xfe\xff"), f"UTF-16BE BOM found in {rel}"
        raw.decode("utf-8")


def test_no_hardcoded_local_user_paths_in_tracked_files():
    for p in _tracked_files():
        if p.suffix.lower() in BINARY_EXTENSIONS:
            continue
        rel = p.relative_to(ROOT).as_posix()
        # Exclude this test file's own regex literal.
        if rel == "tests/test_repo_hygiene.py":
            continue
        text = p.read_text(encoding="utf-8")
        matches = LOCAL_PATH_PATTERN.findall(text)
        assert not matches, f"Hardcoded local path found in {rel}: {matches}"
