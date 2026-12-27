# SPDX-License-Identifier: MIT
"""Keep this experiment MIT-licensed and free of bundled backend code."""

import ast
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

ALLOWED_FILES = {
    ".gitignore",
    "README.md",
    "pyproject.toml",
    "requirements.in",
    "requirements.txt",
    "jmri_adapter/__init__.py",
    "jmri_adapter/egress.py",
    "jmri_adapter/protocol.py",
    "jmri_adapter/license_policy.py",
    "jmri_adapter/sidecar.py",
    "jmri_adapter/router.py",
    "tests/conftest.py",
    "tests/test_protocol_router.py",
    "tests/test_sidecar.py",
    "tests/test_static.py",
    "tests/test_review_regressions.py",
}
IGNORED_DIRS = {".venv", "__pycache__", ".pytest_cache"}


def source_files():
    found = []
    for p in ROOT.rglob("*"):
        rel = p.relative_to(ROOT)
        if any(part in IGNORED_DIRS or part.endswith(".egg-info") for part in rel.parts):
            continue
        if p.is_file() or p.is_symlink():
            found.append(rel.as_posix())
    return found


def test_only_expected_files_and_no_vendored_backends():
    files = source_files()
    assert set(files) == ALLOWED_FILES
    for name in files:
        p = ROOT / name
        assert not p.is_symlink()
        text = p.read_text(encoding="utf-8")
        if name.startswith("jmri_adapter/"):
            assert text.startswith("# SPDX-License-Identifier: MIT\n")
        if name.startswith("tests/"):
            assert text.startswith("# SPDX-License-Identifier: MIT\n")


def test_stdlib_only_imports():
    for folder in ("jmri_adapter", "tests"):
        for p in (ROOT / folder).glob("*.py"):
            tree = ast.parse(p.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                names = []
                if isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom) and node.level == 0:
                    names = [node.module or ""]
                elif isinstance(node, ast.Call):
                    fn = node.func
                    called = fn.id if isinstance(fn, ast.Name) else fn.attr if isinstance(fn, ast.Attribute) else ""
                    assert called not in {"__import__", "import_module", "exec", "eval"}, p.name
                for name in names:
                    top = name.split(".")[0]
                    allowed = set(sys.stdlib_module_names) | {"jmri_adapter"}
                    if folder == "tests":
                        allowed |= {"pytest", "conftest"}
                    assert top in allowed, f"{p.name}: {name}"


def test_package_license_and_dependencies():
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    assert project["license"] == {"text": "MIT"}
    assert project["dependencies"] == []
    assert project["optional-dependencies"] == {"test": ["pytest==9.2.0"]}
    root_license = ROOT.parents[1] / "LICENSE"
    assert root_license.read_text().startswith("MIT License")

    locked = []
    for line in (ROOT / "requirements.txt").read_text().splitlines():
        if line and not line.startswith((" ", "#")):
            locked.append(line.split("==")[0])
    assert set(locked) == {"pytest", "iniconfig", "packaging", "pluggy", "pygments"}
