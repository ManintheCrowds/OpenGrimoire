"""Discovery-only CodeModeClient check against the trial server.

`execute` is intentionally never called. It runs caller-supplied Python in a
local sandbox and would require the `fastmcp[code-mode]` extra
(`pydantic-monty`). That would widen this trial's risk, so these tests only
wrap the in-process client and use `search` and `get_schema`.
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
from collections.abc import Awaitable, Callable
from pathlib import Path

from fastmcp import Client
from fastmcp.experimental.client.code_mode import CodeModeClient

import server


def _run(body: Callable[[], Awaitable[None]]) -> None:
    asyncio.run(body())


def test_codemode_client_discovers_catalog_ping_without_execute() -> None:
    async def body() -> None:
        async with Client(server.build_server()) as client:
            wrapped = CodeModeClient(client)
            tools = await wrapped.list_tools()
            names = [tool.name for tool in tools]
            assert set(names) == {"search", "get_schema", "execute"}
            assert "catalog_ping" not in names

            found = await wrapped.call_tool("search", {"query": "catalog_ping"})
            assert found.data is not None
            assert "catalog_ping" in str(found.data)

            schema = await wrapped.call_tool("get_schema", {"tools": ["catalog_ping"]})
            assert schema.data is not None
            assert "catalog_ping" in str(schema.data)

    _run(body)


def test_codemode_trial_source_never_calls_execute() -> None:
    """Fail if this module starts invoking the execute meta-tool."""
    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        args = node.args
        if not args:
            continue
        first = args[0]
        if isinstance(first, ast.Constant) and first.value == "execute":
            func = node.func
            attr = func.attr if isinstance(func, ast.Attribute) else None
            name = func.id if isinstance(func, ast.Name) else None
            if attr == "call_tool" or name == "call_tool":
                raise AssertionError("CodeModeClient trial must not call execute")


def test_codemode_extra_is_not_installed() -> None:
    root = Path(server.__file__).resolve().parent
    lock = (root / "requirements.txt").read_text(encoding="utf-8")
    assert "pydantic-monty" not in lock
    assert "pydantic_monty" not in lock
    requirements_in = (root / "requirements.in").read_text(encoding="utf-8")
    assert "code-mode" not in requirements_in
    assert importlib.util.find_spec("pydantic_monty") is None
