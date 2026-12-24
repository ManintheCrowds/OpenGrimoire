"""Route tables for NOCA v0.0.2 Lite mode.

FULL_ROUTES mirrors the Lite route catalog in NOCA `agent/src/noca_agent/lite.py`
(ROUTES) at v0.0.2. SMOKE_ROUTES is the only set this first slice may call:
three read-only routes. Every other route, including other read-only routes, is
refused before the safety gate or any transport sees it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

SERVICES = ("computer", "browser", "terminal")
_ID_SEGMENT = r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}"


class RouteError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


@dataclass(frozen=True)
class Route:
    name: str
    service: str
    method: str
    path: str
    mutating: bool

    @property
    def pattern(self) -> re.Pattern[str]:
        escaped = re.escape(self.path)
        return re.compile("^" + re.sub(r"\\\{[a-z_]+\\\}", _ID_SEGMENT, escaped) + "$")


# (name, service, method, path, mutating)
_FULL = (
    ("computer.health_live", "computer", "GET", "/health/live", False),
    ("computer.health_ready", "computer", "GET", "/health/ready", False),
    ("computer.screenshot", "computer", "GET", "/screenshot/", False),
    ("computer.screen", "computer", "GET", "/screenshot/screen", False),
    ("computer.screenshot_capabilities", "computer", "GET", "/screenshot/capabilities", False),
    ("computer.artifact", "computer", "GET", "/artifacts/{artifact_id}", False),
    ("computer.actions", "computer", "POST", "/actions", True),
    ("computer.mouse_click", "computer", "POST", "/mouse/click", True),
    ("computer.mouse_move", "computer", "POST", "/mouse/moveTo", True),
    ("computer.mouse_drag", "computer", "POST", "/mouse/drag", True),
    ("computer.mouse_scroll", "computer", "POST", "/mouse/scroll", True),
    ("computer.keyboard_type", "computer", "POST", "/keyboard/type", True),
    ("computer.keyboard_press", "computer", "POST", "/keyboard/keyPress", True),
    ("computer.keyboard_hotkey", "computer", "POST", "/keyboard/hotkey", True),
    ("computer.keyboard_key_down_up", "computer", "POST", "/keyboard/keyDownUp", True),
    ("computer.accessibility_action", "computer", "POST", "/accessibility/action", True),
    ("computer.accessibility_roots", "computer", "GET", "/accessibility/roots", False),
    ("computer.accessibility_windows", "computer", "GET", "/accessibility/windows", False),
    ("computer.accessibility_capabilities", "computer", "GET", "/accessibility/capabilities", False),
    ("computer.accessibility_snapshot", "computer", "POST", "/accessibility/snapshot", False),
    ("computer.accessibility_search", "computer", "POST", "/accessibility/search", False),
    ("computer.accessibility_expand", "computer", "POST", "/accessibility/expand", False),
    ("computer.accessibility_inspect", "computer", "POST", "/accessibility/inspect", False),
    ("computer.accessibility_read_text", "computer", "POST", "/accessibility/read-text", False),
    ("computer.accessibility_diagnostics", "computer", "GET", "/accessibility/diagnostics", False),
    ("computer.input_config", "computer", "GET", "/debug/inputConfig", False),
    ("computer.valid_keys", "computer", "GET", "/debug/validKeys", False),
    ("browser.health", "browser", "GET", "/health", False),
    ("browser.session_create", "browser", "POST", "/session/initiate", True),
    ("browser.session_cleanup", "browser", "POST", "/session/cleanup", True),
    ("browser.session_list", "browser", "GET", "/session/list", False),
    ("browser.session_count", "browser", "GET", "/session/count", False),
    ("browser.navigate", "browser", "POST", "/navigation/go_to_url", True),
    ("browser.go_back", "browser", "POST", "/navigation/go_back", True),
    ("browser.refresh", "browser", "POST", "/navigation/refresh", True),
    ("browser.scroll_to_text", "browser", "POST", "/navigation/scroll_to_text", True),
    ("browser.tab_create", "browser", "POST", "/navigation/create_new_tab", True),
    ("browser.tab_switch", "browser", "POST", "/navigation/switch_tab", True),
    ("browser.tab_close", "browser", "POST", "/navigation/close_tab", True),
    ("browser.click", "browser", "POST", "/interaction/click_element", True),
    ("browser.input_text", "browser", "POST", "/interaction/input_text", True),
    ("browser.scroll", "browser", "POST", "/interaction/scroll", True),
    ("browser.dropdown_options", "browser", "POST", "/interaction/get_dropdown_options", False),
    ("browser.dropdown_select", "browser", "POST", "/interaction/select_dropdown_option", True),
    ("browser.copy_element_text", "browser", "POST", "/interaction/copy_element_text", True),
    ("browser.paste_text", "browser", "POST", "/interaction/paste_text", True),
    ("browser.clipboard_get", "browser", "GET", "/interaction/clipboard/{session_id}", False),
    ("browser.clipboard_clear", "browser", "DELETE", "/interaction/clipboard/{session_id}", True),
    ("browser.page_content", "browser", "POST", "/state/get_page_content", False),
    ("browser.current_state", "browser", "POST", "/state/get_current_state", False),
    ("browser.download_status", "browser", "POST", "/download/get_status", False),
    ("browser.download_progress", "browser", "POST", "/download/get_progress", False),
    ("browser.download_list", "browser", "POST", "/download/get_all", False),
    ("terminal.health", "terminal", "GET", "/health", False),
    ("terminal.server_status", "terminal", "GET", "/status", False),
    ("terminal.command_execute", "terminal", "POST", "/command/execute", True),
    ("terminal.command_execute_async", "terminal", "POST", "/command/execute-async", True),
    ("terminal.working_directory_get", "terminal", "GET", "/command/working-directory", False),
    ("terminal.working_directory_set", "terminal", "POST", "/command/working-directory", True),
    ("terminal.file_read", "terminal", "POST", "/file/read", False),
    ("terminal.file_write", "terminal", "POST", "/file/write", True),
    ("terminal.file_exists", "terminal", "POST", "/file/exists", False),
    ("terminal.file_is_directory", "terminal", "POST", "/file/is-directory", False),
    ("terminal.operation_list", "terminal", "GET", "/operation/", False),
    ("terminal.operation_status", "terminal", "GET", "/operation/{operation_id}", False),
    ("terminal.operation_cancel", "terminal", "DELETE", "/operation/{operation_id}", True),
    ("terminal.operation_output", "terminal", "POST", "/operation/output", False),
    ("terminal.operation_state", "terminal", "POST", "/operation/state", False),
    ("terminal.operation_cleanup", "terminal", "POST", "/operation/cleanup", True),
)

FULL_ROUTES = tuple(Route(*row) for row in _FULL)

# The approved first slice: read-only smoke routes only.
SMOKE_ROUTE_NAMES = frozenset({
    "terminal.server_status",   # GET  terminal /status
    "browser.page_content",     # POST browser  /state/get_page_content
    "computer.screenshot",      # GET  computer /screenshot/
})
SMOKE_ROUTES = tuple(r for r in FULL_ROUTES if r.name in SMOKE_ROUTE_NAMES)
assert len(SMOKE_ROUTES) == 3 and not any(r.mutating for r in SMOKE_ROUTES)


def _check_path(path: str) -> None:
    # Same path rules as NOCA lite.match_route: queries go through params only.
    if (not path.startswith("/") or "//" in path or any(c in path for c in "?#%\\")
            or any(part in (".", "..") for part in path.split("/"))):
        raise RouteError("invalid_path", path)


def match_full_route(service: str, method: str, path: str) -> Route:
    if service not in SERVICES:
        raise RouteError("unknown_service", service)
    _check_path(path)
    method = method.upper()
    for route in FULL_ROUTES:
        if route.service == service and route.method == method and route.pattern.match(path):
            return route
    raise RouteError("unknown_route", f"{service} {method} {path}")


def match_smoke_route(service: str, method: str, path: str) -> Route:
    """Return the route only if it is one of the three read-only smoke routes."""
    route = match_full_route(service, method, path)
    if route.name not in SMOKE_ROUTE_NAMES:
        code = "mutating_route_deferred" if route.mutating else "route_not_in_read_only_slice"
        raise RouteError(code, route.name)
    return route
