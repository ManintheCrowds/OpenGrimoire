# SPDX-License-Identifier: MIT
"""Typed jMRI v1.0 requests, responses, and errors."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, fields
from datetime import datetime
from enum import Enum
from typing import Any, Mapping

RETRIEVAL_VERSION = "1.0"
OPERATIONS = ("list_repos", "search", "retrieve", "metadata")
MAX_QUERY_CHARS = 1000
MAX_RESULTS = 100
MAX_SUMMARY_CHARS = 1000


class ErrorCode(str, Enum):
    # Standard jMRI v1.0 codes.
    NOT_FOUND = "NOT_FOUND"
    NOT_INDEXED = "NOT_INDEXED"
    STALE_ID = "STALE_ID"
    INVALID_ID = "INVALID_ID"
    INVALID_REPO = "INVALID_REPO"
    INDEX_ERROR = "INDEX_ERROR"
    # Adapter extensions.
    INVALID_REQUEST = "INVALID_REQUEST"
    BACKEND_UNAVAILABLE = "BACKEND_UNAVAILABLE"
    BACKEND_TIMEOUT = "BACKEND_TIMEOUT"
    BACKEND_POLICY_VIOLATION = "BACKEND_POLICY_VIOLATION"
    LICENSE_SCOPE_DENIED = "LICENSE_SCOPE_DENIED"
    INCOMPLETE_SOURCE = "INCOMPLETE_SOURCE"
    REQUIRED_CALL_SKIPPED = "REQUIRED_CALL_SKIPPED"


STANDARD_ERROR_CODES = frozenset(
    {"NOT_FOUND", "NOT_INDEXED", "STALE_ID", "INVALID_ID", "INVALID_REPO", "INDEX_ERROR"}
)

# Messages and reasons are fixed strings. Never echo requests, backend output,
# exception text, or filesystem paths into errors or audit events.
MESSAGES = {
    ErrorCode.NOT_FOUND: "The requested item was not found.",
    ErrorCode.NOT_INDEXED: "The requested source has not been indexed.",
    ErrorCode.STALE_ID: "The requested identifier is stale.",
    ErrorCode.INVALID_ID: "The identifier is invalid.",
    ErrorCode.INVALID_REPO: "The repository identifier is invalid.",
    ErrorCode.INDEX_ERROR: "The retrieval backend failed.",
    ErrorCode.INVALID_REQUEST: "The request is invalid.",
    ErrorCode.BACKEND_UNAVAILABLE: "The retrieval backend is unavailable.",
    ErrorCode.BACKEND_TIMEOUT: "The retrieval backend timed out.",
    ErrorCode.BACKEND_POLICY_VIOLATION: "The retrieval backend violated its execution policy.",
    ErrorCode.LICENSE_SCOPE_DENIED: "The caller is not permitted to use this backend.",
    ErrorCode.INCOMPLETE_SOURCE: "The retrieved source is incomplete.",
    ErrorCode.REQUIRED_CALL_SKIPPED: "A required retrieval call did not complete successfully.",
}

REASONS = frozenset(
    {
        "invalid_request",
        "invalid_response",
        "invalid_spec",
        "version_mismatch",
        "hash_mismatch",
        "network_not_isolated",
        "isolation_unavailable",
        "readonly_required",
        "timeout",
        "output_limit",
        "nonzero_exit",
        "license_denied",
        "duplicate_backend",
        "duplicate_repo",
        "unknown_repo",
        "ledger_error",
        "audit_error",
        "backend_error",
        "required_call_skipped",
        "egress_attempt",
        "backend_quarantined",
        "state_not_private",
        "verification_missing",
    }
)


class JMRIError(Exception):
    """A structured error carrying only fixed, non-sensitive text."""

    def __init__(self, code: ErrorCode | str, reason: str | None = None):
        self.code = ErrorCode(code)
        self.reason = reason if reason in REASONS else None
        super().__init__(MESSAGES[self.code])

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code.value,
            "message": MESSAGES[self.code],
            "detail": {"reason": self.reason} if self.reason else {},
        }


def is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _text(value: Any, code: ErrorCode = ErrorCode.INVALID_REQUEST, *, limit: int = 2048,
          empty: bool = False, multiline: bool = False) -> str:
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()):
        raise JMRIError(code)
    if not multiline and any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise JMRIError(code)
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise JMRIError(code) from None
    return value


def _nonneg(value: Any, code: ErrorCode = ErrorCode.INDEX_ERROR) -> int:
    if not is_int(value) or value < 0:
        raise JMRIError(code, "invalid_response" if code == ErrorCode.INDEX_ERROR else "invalid_request")
    return value


def _bool(value: Any, code: ErrorCode = ErrorCode.INDEX_ERROR) -> bool:
    if not isinstance(value, bool):
        raise JMRIError(code, "invalid_response" if code == ErrorCode.INDEX_ERROR else "invalid_request")
    return value


def validate_repo(value: Any) -> str:
    repo = _text(value, ErrorCode.INVALID_REPO, limit=256)
    if (
        repo.startswith(("/", "~"))
        or "\\" in repo
        or any(part in ("", ".", "..") for part in repo.split("/"))
    ):
        raise JMRIError(ErrorCode.INVALID_REPO)
    return repo


def _unsafe_id(value: str) -> bool:
    return (
        value.startswith(("/", "~"))
        or chr(92) in value
        or value.lower().startswith("file:")
        or re.match(r"^[A-Za-z]:/", value) is not None
        or ".." in value.split("::", 1)[0].split("/")
    )


def validate_id(value: Any) -> str:
    value = _text(value, ErrorCode.INVALID_ID)
    if _unsafe_id(value):
        raise JMRIError(ErrorCode.INVALID_ID)
    return value


def _result_id(value: Any) -> str:
    value = _rtext(value)
    if _unsafe_id(value):
        raise _bad()
    return value


def _optional(value: Any, fn):
    return None if value is None else fn(value)


def _mapping(value: Any, code: ErrorCode = ErrorCode.INVALID_REQUEST) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise JMRIError(code)
    return value


def _check_keys(value: Mapping[str, Any], allowed: set[str], required: set[str],
                code: ErrorCode) -> None:
    if any(not isinstance(k, str) for k in value) or set(value) - allowed or required - set(value):
        raise JMRIError(
            code, "invalid_response" if code == ErrorCode.INDEX_ERROR else "invalid_request"
        )


class _Model:
    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for f in fields(self):  # type: ignore[arg-type]
            value = getattr(self, f.name)
            if value is not None:
                out[f.name] = dict(value) if isinstance(value, Mapping) else value
        return out


@dataclass(frozen=True)
class DiscoverRequest(_Model):
    @classmethod
    def parse(cls, data: Mapping[str, Any]) -> "DiscoverRequest":
        _check_keys(_mapping(data), set(), set(), ErrorCode.INVALID_REQUEST)
        return cls()


@dataclass(frozen=True)
class SearchRequest(_Model):
    repo: str
    query: str
    scope: str | None = None
    kind: str | None = None
    max_results: int = 10

    @classmethod
    def parse(cls, data: Mapping[str, Any]) -> "SearchRequest":
        d = _mapping(data)
        _check_keys(d, {"repo", "query", "scope", "kind", "max_results"}, {"repo", "query"},
                    ErrorCode.INVALID_REQUEST)
        n = d.get("max_results", 10)
        if not is_int(n) or not 1 <= n <= MAX_RESULTS:
            raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
        return cls(
            repo=validate_repo(d["repo"]),
            query=_text(d["query"], limit=MAX_QUERY_CHARS, multiline=True),
            scope=_optional(d.get("scope"), _text),
            kind=_optional(d.get("kind"), lambda v: _text(v, limit=64)),
            max_results=n,
        )


@dataclass(frozen=True)
class RetrieveRequest(_Model):
    repo: str
    id: str
    verify: bool = False
    context_lines: int = 0

    @classmethod
    def parse(cls, data: Mapping[str, Any]) -> "RetrieveRequest":
        d = _mapping(data)
        _check_keys(d, {"repo", "id", "verify", "context_lines"}, {"repo", "id"},
                    ErrorCode.INVALID_REQUEST)
        n = _nonneg(d.get("context_lines", 0), ErrorCode.INVALID_REQUEST)
        if n > 100:
            raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
        return cls(
            repo=validate_repo(d["repo"]),
            id=validate_id(d["id"]),
            verify=_bool(d.get("verify", False), ErrorCode.INVALID_REQUEST),
            context_lines=n,
        )


@dataclass(frozen=True)
class MetadataRequest(_Model):
    repo: str
    id: str | None = None

    @classmethod
    def parse(cls, data: Mapping[str, Any]) -> "MetadataRequest":
        d = _mapping(data)
        _check_keys(d, {"repo", "id"}, {"repo"}, ErrorCode.INVALID_REQUEST)
        return cls(repo=validate_repo(d["repo"]), id=_optional(d.get("id"), validate_id))


Request = DiscoverRequest | SearchRequest | RetrieveRequest | MetadataRequest
REQUEST_TYPES = {
    "list_repos": DiscoverRequest,
    "search": SearchRequest,
    "retrieve": RetrieveRequest,
    "metadata": MetadataRequest,
}


def normalize_operation(operation: Any) -> str:
    if operation == "discover":
        return "list_repos"
    if not isinstance(operation, str) or operation not in OPERATIONS:
        raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
    return operation


def parse_request(operation: Any, data: Mapping[str, Any] | None = None) -> Request:
    op = normalize_operation(operation)
    return REQUEST_TYPES[op].parse({} if data is None else data)  # type: ignore[return-value]


def _bad() -> JMRIError:
    return JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")


def _rtext(value: Any, *, limit: int = 2048, empty: bool = False, multiline: bool = False) -> str:
    try:
        return _text(value, ErrorCode.INDEX_ERROR, limit=limit, empty=empty, multiline=multiline)
    except JMRIError:
        raise _bad() from None


def _relative_file(value: Any) -> str:
    s = _rtext(value)
    if s.startswith(("/", "~")) or "\\" in s or ".." in s.split("/"):
        raise _bad()
    return s


def _timestamp(value: Any) -> str:
    s = _rtext(value, limit=64)
    try:
        datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        raise _bad() from None
    return s


def _languages(value: Any) -> dict[str, int]:
    if not isinstance(value, Mapping):
        raise _bad()
    return {_rtext(k, limit=64): _nonneg(v) for k, v in value.items()}


def _response_fields(data: Any, cls: type, required: set[str]) -> dict[str, Any]:
    if not isinstance(data, Mapping):
        raise _bad()
    allowed = {f.name for f in fields(cls)}
    _check_keys(data, allowed, required, ErrorCode.INDEX_ERROR)
    return dict(data)


@dataclass(frozen=True)
class KnowledgeSource(_Model):
    repo: str
    indexed_at: str
    id: str = ""
    name: str = ""
    symbol_count: int | None = None
    file_count: int | None = None
    languages: Mapping[str, int] | None = None
    index_version: int | None = None

    @classmethod
    def parse(cls, data: Any) -> "KnowledgeSource":
        d = _response_fields(data, cls, {"indexed_at"})
        if "repo" not in d and "id" not in d:
            raise _bad()
        repo = d.get("repo", d.get("id"))
        try:
            validate_repo(repo)
        except JMRIError:
            raise _bad() from None
        if "id" in d and d["id"] != repo:
            raise _bad()
        return cls(
            repo=repo,
            indexed_at=_timestamp(d["indexed_at"]),
            id=repo,
            name=_rtext(d.get("name", repo), limit=256),
            symbol_count=_optional(d.get("symbol_count"), _nonneg),
            file_count=_optional(d.get("file_count"), _nonneg),
            languages=_optional(d.get("languages"), _languages),
            index_version=_optional(d.get("index_version"), _nonneg),
        )


@dataclass(frozen=True)
class SearchHit(_Model):
    id: str
    kind: str
    name: str
    file: str
    line: int | None = None
    signature: str | None = None
    summary: str | None = None
    score: float | None = None
    citation: bool | None = None

    @classmethod
    def parse(cls, data: Any) -> "SearchHit":
        # Full-content fields such as source, content, body, and text are rejected.
        d = _response_fields(data, cls, {"id", "kind", "name", "file"})
        score = d.get("score")
        if score is not None:
            if isinstance(score, bool) or not isinstance(score, (int, float)):
                raise _bad()
            if not math.isfinite(score):
                raise _bad()
            score = float(score)
        return cls(
            id=_result_id(d["id"]),
            kind=_rtext(d["kind"], limit=64),
            name=_rtext(d["name"]),
            file=_relative_file(d["file"]),
            line=_optional(d.get("line"), _nonneg),
            signature=_optional(d.get("signature"), lambda v: _rtext(v, limit=1000, empty=True, multiline=True)),
            summary=_optional(
                d.get("summary"),
                lambda v: _rtext(v, limit=MAX_SUMMARY_CHARS, empty=True, multiline=True),
            ),
            score=score,
            citation=_optional(d.get("citation"), _bool),
        )


@dataclass(frozen=True)
class RetrievedItem(_Model):
    id: str
    kind: str
    file: str
    source: str | None = None
    content: str | None = None
    line: int | None = None
    end_line: int | None = None
    content_hash: str | None = None
    source_drift: bool | None = None
    content_verified: bool | None = None
    truncated: bool | None = None

    @classmethod
    def parse(cls, data: Any) -> "RetrievedItem":
        d = _response_fields(data, cls, {"id", "kind", "file"})
        if (d.get("source") is None) == (d.get("content") is None):
            raise _bad()
        body = lambda v: _rtext(v, limit=16 * 1024 * 1024, empty=True, multiline=True)
        line = _optional(d.get("line"), _nonneg)
        end = _optional(d.get("end_line"), _nonneg)
        if line is not None and end is not None and end < line:
            raise _bad()
        return cls(
            id=_result_id(d["id"]),
            kind=_rtext(d["kind"], limit=64),
            file=_relative_file(d["file"]),
            source=_optional(d.get("source"), body),
            content=_optional(d.get("content"), body),
            line=line,
            end_line=end,
            content_hash=_optional(d.get("content_hash"), lambda v: _rtext(v, limit=256)),
            source_drift=_optional(d.get("source_drift"), _bool),
            content_verified=_optional(d.get("content_verified"), _bool),
            truncated=_optional(d.get("truncated"), _bool),
        )


@dataclass(frozen=True)
class MetadataResult(_Model):
    repo: str | None = None
    indexed_at: str | None = None
    id: str | None = None
    file: str | None = None
    file_count: int | None = None
    symbol_count: int | None = None
    languages: Mapping[str, int] | None = None
    index_version: int | None = None
    estimated_naive_tokens: int | None = None
    index_size_bytes: int | None = None
    file_size_bytes: int | None = None
    symbol_size_bytes: int | None = None
    estimated_file_tokens: int | None = None
    estimated_symbol_tokens: int | None = None
    estimated_savings: int | None = None

    @classmethod
    def parse(cls, data: Any) -> "MetadataResult":
        d = _response_fields(data, cls, set())
        if "id" in d:
            if "file" not in d:
                raise _bad()
        elif "repo" not in d or "indexed_at" not in d:
            raise _bad()
        out: dict[str, Any] = {}
        for k, v in d.items():
            if k == "repo":
                try:
                    out[k] = validate_repo(v)
                except JMRIError:
                    raise _bad() from None
            elif k == "indexed_at":
                out[k] = _timestamp(v)
            elif k == "id":
                out[k] = _result_id(v)
            elif k == "file":
                out[k] = _relative_file(v)
            elif k == "languages":
                out[k] = _languages(v)
            else:
                out[k] = _nonneg(v)
        return cls(**out)


@dataclass(frozen=True)
class Meta:
    tokens_saved: int
    total_tokens_saved: int
    response_tokens: int = 0
    naive_tokens: int = 0
    retrieval_version: str = RETRIEVAL_VERSION
    retrieval_engine: str = "jmri-adapter"
    timing_ms: float = 0.0
    license_id: str | None = None
    deployment_scope: str | None = None
    call_id: str | None = None
    licenses: tuple[tuple[str, str], ...] | None = None

    def __post_init__(self) -> None:
        for value in (self.tokens_saved, self.total_tokens_saved, self.response_tokens,
                      self.naive_tokens):
            _nonneg(value)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "tokens_saved": self.tokens_saved,
            "total_tokens_saved": self.total_tokens_saved,
            "response_tokens": self.response_tokens,
            "naive_tokens": self.naive_tokens,
            "retrieval_version": self.retrieval_version,
            "retrieval_engine": self.retrieval_engine,
            "timing_ms": self.timing_ms,
            "trust": "untrusted",
        }
        for name in ("license_id", "deployment_scope", "call_id"):
            value = getattr(self, name)
            if value is not None:
                out[name] = value
        if self.licenses is not None:
            out["licenses"] = [
                {"license_id": license_id, "deployment_scope": scope}
                for license_id, scope in self.licenses
            ]
        return out


@dataclass(frozen=True)
class Response:
    meta: Meta
    result: Any = None
    error: JMRIError | None = None
    truncated: bool = False

    def to_dict(self) -> dict[str, Any]:
        if self.error is not None:
            return {"error": self.error.to_dict(), "truncated": False, "_meta": self.meta.to_dict()}
        return {"result": self.result, "truncated": self.truncated, "_meta": self.meta.to_dict()}


def error_response(error: JMRIError, total_tokens_saved: int = 0) -> dict[str, Any]:
    return Response(meta=Meta(0, total_tokens_saved), error=error).to_dict()


def canonical_json(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def estimate_savings(raw_bytes: int, response_bytes: int) -> int:
    return max(0, (_nonneg(raw_bytes) - _nonneg(response_bytes)) // 4)


def strict_json_loads(data: bytes | str) -> Any:
    def pairs(items):
        out = {}
        for k, v in items:
            if k in out:
                raise ValueError("duplicate key")
            out[k] = v
        return out

    def constant(_: str):
        raise ValueError("non-finite number")

    try:
        if isinstance(data, bytes):
            data = data.decode("utf-8")
        return json.loads(data, object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, UnicodeError, RecursionError):
        raise _bad() from None


def propagation_truncated(*values: Any) -> bool:
    """OR together truncation flags, rejecting non-boolean claims."""
    result = False
    for value in values:
        if _bool(value):
            result = True
    return result
