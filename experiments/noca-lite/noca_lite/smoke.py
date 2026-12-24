"""Read-only smoke slice: terminal /status, browser page content, computer screenshot."""

from __future__ import annotations

from typing import Any

from .safety_gate import ControllerCall, DispatchResult, GuardedDispatcher

SMOKE_CALLS = (
    ControllerCall("terminal", "GET", "/status"),
    ControllerCall("browser", "POST", "/state/get_page_content"),
    ControllerCall("computer", "GET", "/screenshot/"),
)


def run_smoke(dispatcher: GuardedDispatcher,
              browser_body: dict[str, Any] | None = None) -> list[DispatchResult]:
    results = []
    for call in SMOKE_CALLS:
        if call.service == "browser" and browser_body is not None:
            call = ControllerCall(call.service, call.method, call.path, dict(browser_body))
        results.append(dispatcher.dispatch(call))
    return results
