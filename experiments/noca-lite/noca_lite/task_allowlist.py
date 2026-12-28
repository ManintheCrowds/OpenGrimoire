"""Per-task route allowlists for NOCA Lite (upgrade #2).

The global table (`routes.FULL_ROUTES`) lists all 69 Lite routes. A task or
workflow declares the minimal set of routes it needs as a `TaskAllowlist`.
The safety gate checks that declaration before it consults any policy or
approval flow, and hard-denies anything outside it (`outside_task_allowlist`).

A task allowlist can only narrow. It is resolved against the global table when
it is built, so an unknown route cannot be declared, and a route that is in the
allowlist still gets the global policy verdict afterwards. A globally denied
route therefore stays denied even when a task lists it.

Entries may be a route name (`"terminal.server_status"`), a
`(service, path)` pair, or a `(service, method, path)` triple. Paths must be
written exactly as the global table spells them, so `/screenshot` does not
declare `/screenshot/`. Calls are matched with the same path rules and route
patterns as `routes.match_full_route`, so traversal, encoded separators,
queries, doubled slashes and method or service mismatches never match.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from .routes import FULL_ROUTES, SERVICES, Route, RouteError, _check_path

_BY_NAME = {r.name: r for r in FULL_ROUTES}


class AllowlistError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


def _resolve_entry(entry: object) -> tuple[Route, ...]:
    if isinstance(entry, str):
        route = _BY_NAME.get(entry)
        if route is None:
            raise AllowlistError("unknown_route_in_task_allowlist", entry)
        return (route,)
    if isinstance(entry, tuple) and len(entry) in (2, 3) and all(isinstance(p, str) for p in entry):
        if len(entry) == 2:
            service, path = entry
            method = None
        else:
            service, method, path = entry
            method = method.upper()
        if service not in SERVICES:
            raise AllowlistError("unknown_route_in_task_allowlist", f"{service} {path}")
        matches = tuple(r for r in FULL_ROUTES if r.service == service and r.path == path
                        and (method is None or r.method == method))
        if not matches:
            raise AllowlistError("unknown_route_in_task_allowlist",
                                 " ".join(p for p in (service, method, path) if p))
        if len(matches) > 1:
            raise AllowlistError("ambiguous_task_allowlist_entry", f"{service} {path}")
        return matches
    raise AllowlistError("invalid_task_allowlist_entry", type(entry).__name__)


@dataclass(frozen=True)
class TaskAllowlist:
    """The minimal set of global routes one task or workflow may call."""

    task_id: str
    routes: frozenset[Route]

    @classmethod
    def declare(cls, task_id: str, entries: Iterable[object]) -> "TaskAllowlist":
        if not isinstance(task_id, str) or not task_id:
            raise AllowlistError("invalid_task_id")
        if isinstance(entries, (str, bytes)):
            raise AllowlistError("invalid_task_allowlist_entry", "expected a collection of entries")
        resolved: set[Route] = set()
        for entry in entries:
            resolved.update(_resolve_entry(entry))
        return cls(task_id, frozenset(resolved))

    @property
    def route_names(self) -> frozenset[str]:
        return frozenset(r.name for r in self.routes)

    def match(self, service: object, method: object, path: object) -> Route | None:
        """Return the declared route this call matches, or None.

        Uses the global path rules (leading slash, no `//`, `?`, `#`, `%`,
        `\\`, `.` or `..` segments) and the declared routes' own patterns.
        """
        if not isinstance(service, str) or not isinstance(method, str) or not isinstance(path, str):
            return None
        if service not in SERVICES:
            return None
        try:
            _check_path(path)
        except RouteError:
            return None
        method = method.upper()
        for route in sorted(self.routes, key=lambda r: r.name):
            if route.service == service and route.method == method and route.pattern.match(path):
                return route
        return None


# The read-only smoke slice declares only its three routes.
SMOKE_TASK_ID = "noca-lite-readonly-smoke"
SMOKE_TASK_ALLOWLIST = TaskAllowlist.declare(SMOKE_TASK_ID, (
    ("terminal", "/status"),                  # GET  terminal /status
    ("browser", "/state/get_page_content"),   # POST browser  /state/get_page_content
    ("computer", "/screenshot/"),             # GET  computer /screenshot/
))
assert SMOKE_TASK_ALLOWLIST.route_names == {
    "terminal.server_status", "browser.page_content", "computer.screenshot"}
