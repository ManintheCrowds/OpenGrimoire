"""Loopback-only HTTP client for NOCA v0.0.2 Lite controllers.

Used by the offline tests against a mock, and available for a direct read of a
controller that is reachable on loopback. The approved transport is the managed
Lite sandbox (see hardening.managed_lite_send_argv); this client speaks the same
routes and bearer auth. Standard library only. Redirects are never followed,
proxies are ignored, and only the three read-only smoke routes can be sent.
"""

from __future__ import annotations

import ipaddress
import json
import ssl
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Mapping

from .routes import RouteError, match_smoke_route

WILDCARD_HOSTS = {"0.0.0.0", "::", "[::]", "*", ""}


class AdapterError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


def _is_loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def validate_base_url(url: str) -> urllib.parse.SplitResult:
    """Accept only http(s)://127.0.0.1[:port] or http(s)://[::1][:port]."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise AdapterError("bad_scheme", parts.scheme)
    if parts.username or parts.password:
        raise AdapterError("credentials_in_url", "use the bearer header, not the URL")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise AdapterError("bad_base_url", "expected scheme://host[:port]")
    host = parts.hostname or ""
    if host in WILDCARD_HOSTS:
        raise AdapterError("wildcard_address_refused", host or "<empty>")
    if not _is_loopback(host):
        raise AdapterError("non_loopback_refused", host)
    return parts


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class ControllerResponse:
    status_code: int
    headers: Mapping[str, str]
    body: Any


@dataclass
class LiteControllerClient:
    base_urls: Mapping[str, str]
    token: str = field(repr=False, default="")
    auth_header: str = "Authorization"
    ca_file: str | None = None
    timeout: float = 30.0

    def __post_init__(self) -> None:
        if not self.token:
            raise AdapterError("missing_bearer_token", "a controller bearer token is required")
        for url in self.base_urls.values():
            validate_base_url(url)

    def _opener(self, scheme: str) -> urllib.request.OpenerDirector:
        handlers: list[urllib.request.BaseHandler] = [_NoRedirect(), urllib.request.ProxyHandler({})]
        if scheme == "https":
            handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=self.ca_file)))
        return urllib.request.build_opener(*handlers)

    def request(self, service: str, method: str, path: str, *, body: Any = None) -> ControllerResponse:
        try:
            route = match_smoke_route(service, method, path)
        except RouteError as exc:
            raise AdapterError(exc.code, exc.detail) from None
        base = self.base_urls.get(service)
        if not base:
            raise AdapterError("missing_service_url", service)
        validate_base_url(base)
        data = None
        headers = {"Accept": "application/json", self.auth_header: "Bearer " + self.token}
        if body is not None:
            data = json.dumps(body, allow_nan=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(base.rstrip("/") + path, data=data,
                                     method=route.method, headers=headers)
        try:
            with self._opener(urllib.parse.urlsplit(base).scheme).open(req, timeout=self.timeout) as resp:
                status, raw, rh = resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as exc:
            status, raw, rh = exc.code, exc.read(), exc.headers
        except (urllib.error.URLError, OSError) as exc:
            raise AdapterError("service_transport_error", type(exc).__name__) from None
        text = raw.decode("utf-8", errors="replace")
        try:
            parsed: Any = json.loads(text) if text else None
        except ValueError:
            parsed = text
        clean = {k.lower(): v for k, v in rh.items() if k.lower() != "set-cookie"}
        return ControllerResponse(status, clean, parsed)
