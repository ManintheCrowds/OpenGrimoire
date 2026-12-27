# SPDX-License-Identifier: MIT
"""Thin router over retrieval backend plugins."""

from __future__ import annotations

import fcntl
import os
import stat
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Iterator, Mapping, Protocol, Sequence, runtime_checkable

from .license_policy import CallerPolicy, DeploymentScope, LicenseTag
from .protocol import (
    DiscoverRequest,
    ErrorCode,
    JMRIError,
    KnowledgeSource,
    Meta,
    MetadataRequest,
    MetadataResult,
    Response,
    RetrieveRequest,
    RetrievedItem,
    SearchHit,
    SearchRequest,
    canonical_json,
    estimate_savings,
    _nonneg,
    normalize_operation,
    parse_request,
    propagation_truncated,
    strict_json_loads,
    validate_repo,
)
from .sidecar import BACKEND_ERROR_CODES, BACKEND_ID, AuditSink, BackendResponse, SidecarRunner


@runtime_checkable
class RetrievalBackend(Protocol):
    @property
    def backend_id(self) -> str: ...

    @property
    def license_tag(self) -> LicenseTag: ...

    def list_repos(self, request: DiscoverRequest) -> BackendResponse: ...
    def search(self, request: SearchRequest) -> BackendResponse: ...
    def retrieve(self, request: RetrieveRequest) -> BackendResponse: ...
    def metadata(self, request: MetadataRequest) -> BackendResponse: ...


class SidecarBackend:
    """Adapt a SidecarRunner to the RetrievalBackend protocol."""

    def __init__(self, runner: SidecarRunner):
        self.runner = runner

    @property
    def backend_id(self) -> str:
        return self.runner.spec.backend_id

    @property
    def license_tag(self) -> LicenseTag:
        return self.runner.spec.license_tag

    def list_repos(self, request: DiscoverRequest) -> BackendResponse:
        return self.runner.execute("list_repos", request.to_dict())

    def search(self, request: SearchRequest) -> BackendResponse:
        return self.runner.execute("search", request.to_dict())

    def retrieve(self, request: RetrieveRequest) -> BackendResponse:
        return self.runner.execute("retrieve", request.to_dict())

    def metadata(self, request: MetadataRequest) -> BackendResponse:
        return self.runner.execute("metadata", request.to_dict())


@dataclass(frozen=True)
class CallRecord:
    call_id: str
    operation: str
    backend_id: str | None
    status: str
    truncated: bool


@dataclass(frozen=True)
class RequiredCall:
    operation: str
    backend_id: str | None = None


class SavingsLedger:
    """Adapter-owned persistent token counter."""

    def __init__(self, path: str | os.PathLike[str]):
        self.path = Path(path)
        self._lock = threading.RLock()

    @contextmanager
    def _locked(self) -> Iterator[None]:
        fd = None
        try:
            with self._lock:
                lock_path = str(self.path) + ".lock"
                fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX)
                    yield
                finally:
                    os.close(fd)
        except JMRIError:
            raise
        except OSError:
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "ledger_error") from None

    def _read(self) -> int:
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return 0
        except OSError:
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "ledger_error") from None
        try:
            with os.fdopen(fd, "rb") as f:
                if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                    raise ValueError()
                data = strict_json_loads(f.read(4097))
            if not isinstance(data, dict) or set(data) != {"total_tokens_saved"}:
                raise ValueError()
            total = data["total_tokens_saved"]
            if not isinstance(total, int) or isinstance(total, bool) or total < 0:
                raise ValueError()
            return total
        except (OSError, ValueError, JMRIError):
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "ledger_error") from None

    def read(self) -> int:
        with self._locked():
            return self._read()

    def add(self, amount: int, *, before_commit=None) -> int:
        _nonneg(amount, ErrorCode.INVALID_REQUEST)
        with self._locked():
            total = self._read() + amount
            if before_commit is not None:
                before_commit(total)
            if amount == 0:
                return total
            tmp = None
            try:
                fd, tmp = tempfile.mkstemp(prefix=".jmri-", dir=self.path.parent)
                with os.fdopen(fd, "wb") as f:
                    f.write(canonical_json({"total_tokens_saved": total}))
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, self.path)
                tmp = None
            except OSError:
                raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "ledger_error") from None
            finally:
                if tmp is not None:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
            return total


@dataclass(frozen=True)
class _Registration:
    backend: RetrievalBackend
    backend_id: str
    repos: tuple[str, ...]


class Router:
    def __init__(
        self,
        ledger_path: str | os.PathLike[str],
        *,
        policy: CallerPolicy | None = None,
        audit: AuditSink | None = None,
        max_response_bytes: int = 1024 * 1024,
    ):
        if policy is not None and not isinstance(policy, CallerPolicy):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        if not isinstance(max_response_bytes, int) or isinstance(max_response_bytes, bool) or max_response_bytes <= 0:
            raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
        self._policy = CallerPolicy() if policy is None else policy
        self._ledger = SavingsLedger(ledger_path)
        self._audit = audit
        self._max_response_bytes = max_response_bytes
        self._backends: dict[str, _Registration] = {}
        self._repos: dict[str, str] = {}
        self._baselines: dict[str, tuple[str, ...]] = {}
        self._calls: list[CallRecord] = []
        self._lock = threading.RLock()

    @property
    def calls(self) -> tuple[CallRecord, ...]:
        with self._lock:
            return tuple(self._calls)

    def register(
        self,
        backend: RetrievalBackend,
        repos: Iterable[str],
        *,
        baseline_paths: Mapping[str, Sequence[str]] | None = None,
    ) -> None:
        """Register a plugin for logical repositories.

        baseline_paths are operator-configured files whose sizes are used to
        compute token savings. Without them, savings are recorded as zero.
        """
        with self._lock:
            if not isinstance(backend, RetrievalBackend):
                raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
            backend_id = backend.backend_id
            if not isinstance(backend_id, str) or not BACKEND_ID.fullmatch(backend_id):
                raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
            if backend_id in self._backends:
                raise JMRIError(ErrorCode.INVALID_REQUEST, "duplicate_backend")
            tag = backend.license_tag
            # Validate the declaration even if this router cannot call the backend.
            CallerPolicy(DeploymentScope.PERSONAL_INTERNAL_ONLY).enforce(tag, backend_id)
            if isinstance(repos, str):
                raise JMRIError(ErrorCode.INVALID_REPO)
            names = tuple(validate_repo(r) for r in repos)
            if len(set(names)) != len(names) or any(r in self._repos for r in names):
                raise JMRIError(ErrorCode.INVALID_REPO, "duplicate_repo")
            baselines: dict[str, tuple[str, ...]] = {}
            for repo, paths in (baseline_paths or {}).items():
                if repo not in names or isinstance(paths, str):
                    raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
                values = tuple(os.fspath(p) for p in paths)
                if any(not isinstance(p, str) or not os.path.isabs(p) for p in values):
                    raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")
                baselines[repo] = tuple(dict.fromkeys(values))
            if isinstance(backend, SidecarBackend) and backend.runner.spec.state_dir is not None:
                state = Path(backend.runner.spec.state_dir).resolve()
                ledger = self._ledger.path.resolve()
                if ledger == state or state in ledger.parents:
                    raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "invalid_spec")
            self._backends[backend_id] = _Registration(backend, backend_id, names)
            for name in names:
                self._repos[name] = backend_id
            self._baselines.update(baselines)

    def list_repos(self) -> dict[str, Any]:
        return self.dispatch("list_repos", {})

    def discover(self) -> dict[str, Any]:
        return self.list_repos()

    def search(self, repo: str, query: str, **kwargs: Any) -> dict[str, Any]:
        return self.dispatch("search", {"repo": repo, "query": query, **kwargs})

    def retrieve(self, repo: str, id: str, **kwargs: Any) -> dict[str, Any]:
        return self.dispatch("retrieve", {"repo": repo, "id": id, **kwargs})

    def metadata(self, repo: str, **kwargs: Any) -> dict[str, Any]:
        return self.dispatch("metadata", {"repo": repo, **kwargs})

    def _gate(self, reg: _Registration) -> LicenseTag:
        if reg.backend.backend_id != reg.backend_id:
            raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "invalid_response")
        tag = reg.backend.license_tag
        self._policy.enforce(tag, reg.backend_id)
        return tag

    @staticmethod
    def _invoke(reg: _Registration, operation: str, request: Any) -> BackendResponse:
        try:
            response = getattr(reg.backend, operation)(request)
        except JMRIError as exc:
            # SidecarRunner raises its own enforcement errors; its decoder
            # already restricts errors reported by the sidecar itself.
            if isinstance(reg.backend, SidecarBackend):
                raise
            if exc.code.value in BACKEND_ERROR_CODES:
                raise
            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response") from None
        if not isinstance(response, BackendResponse):
            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
        propagation_truncated(response.truncated)
        return response

    @staticmethod
    def _provenance(reg: _Registration, tag: LicenseTag) -> dict[str, Any]:
        out: dict[str, Any] = {
            "backend_id": reg.backend_id,
            "license_id": tag.license_id,
            "deployment_scope": DeploymentScope(tag.deployment_scope).value,
        }
        if isinstance(reg.backend, SidecarBackend):
            spec = reg.backend.runner.spec
            out.update(
                {
                    "backend_version": spec.pinned_version,
                    "isolation": spec.network_mode,
                    "pinned_digest": "sha256:" + spec.expected_sha256,
                }
            )
        return out

    def _raw_bytes(self, repos: Iterable[str]) -> int:
        total = 0
        seen: set[str] = set()
        for repo in repos:
            for path in self._baselines.get(repo, ()):
                if path in seen:
                    continue
                seen.add(path)
                try:
                    st = os.lstat(path)
                except OSError:
                    raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "backend_error") from None
                if not stat.S_ISREG(st.st_mode):
                    raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "invalid_spec")
                total += st.st_size
        return total

    def dispatch(self, operation: str, params: Mapping[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            return self._dispatch(operation, params)

    def _dispatch(self, operation: str, params: Mapping[str, Any] | None) -> dict[str, Any]:
        started = time.monotonic()
        call_id = uuid.uuid4().hex
        op = "unknown"
        backend_id: str | None = None
        tag: LicenseTag | None = None
        truncated = False
        try:
            op = normalize_operation(operation)
            # Snapshot caller data so later mutation cannot change the dispatched call.
            try:
                if params is not None and not isinstance(params, Mapping):
                    raise ValueError("parameters must be a mapping")
                snapshot = strict_json_loads(canonical_json({} if params is None else dict(params)))
            except Exception:
                raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request") from None
            request = parse_request(op, snapshot)

            if isinstance(request, DiscoverRequest):
                result: Any = []
                used: list[str] = []
                for reg in self._backends.values():
                    try:
                        current = self._gate(reg)
                    except JMRIError as exc:
                        if exc.code == ErrorCode.LICENSE_SCOPE_DENIED:
                            continue
                        raise
                    response = self._invoke(reg, op, request)
                    if not isinstance(response.result, list):
                        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                    seen: set[str] = set()
                    for item in response.result:
                        source = KnowledgeSource.parse(item)
                        if source.repo not in reg.repos or source.repo in seen:
                            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                        seen.add(source.repo)
                        entry = source.to_dict()
                        entry["backend"] = self._provenance(reg, current)
                        result.append(entry)
                        used.append(source.repo)
                    truncated = propagation_truncated(truncated, response.truncated)
            else:
                repo = request.repo
                if repo not in self._repos:
                    raise JMRIError(ErrorCode.NOT_FOUND, "unknown_repo")
                backend_id = self._repos[repo]
                reg = self._backends[backend_id]
                tag = self._gate(reg)
                response = self._invoke(reg, op, request)
                truncated = response.truncated
                used = [repo]

                if isinstance(request, SearchRequest):
                    if not isinstance(response.result, list):
                        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                    hits = [SearchHit.parse(item).to_dict() for item in response.result]
                    if len(hits) > request.max_results:
                        hits = hits[: request.max_results]
                        truncated = True
                    result = hits
                elif isinstance(request, RetrieveRequest):
                    item = RetrievedItem.parse(response.result)
                    if item.id != request.id:
                        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                    if request.verify:
                        verified = item.content_verified is True and item.source_drift is not True
                        drifted = item.source_drift is True and item.content_verified is not True
                        if not item.content_hash or not (verified or drifted):
                            raise JMRIError(ErrorCode.INDEX_ERROR, "verification_missing")
                    truncated = propagation_truncated(truncated, bool(item.truncated))
                    result = item.to_dict()
                elif isinstance(request, MetadataRequest):
                    meta = MetadataResult.parse(response.result)
                    if request.id is not None:
                        if meta.id != request.id or (meta.repo is not None and meta.repo != repo):
                            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                    elif meta.id is not None or meta.repo != repo:
                        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                    result = meta.to_dict()
                else:  # pragma: no cover
                    raise JMRIError(ErrorCode.INVALID_REQUEST, "invalid_request")

            size = len(canonical_json(result))
            if size > self._max_response_bytes:
                raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "output_limit")
            raw = self._raw_bytes(used)
            saved = estimate_savings(raw, size)
            record = CallRecord(call_id, op, backend_id, "ok", truncated)
            license_id = tag.license_id if tag else None
            scope = DeploymentScope(tag.deployment_scope).value if tag else None
            licenses = None
            if isinstance(request, DiscoverRequest):
                licenses = tuple(dict.fromkeys(
                    (entry["backend"]["license_id"], entry["backend"]["deployment_scope"])
                    for entry in result
                ))
                if len(licenses) == 1:
                    license_id, scope = licenses[0]
                elif not licenses:
                    # No backend contributed data; report the adapter's license.
                    license_id, scope = "MIT", DeploymentScope.PUBLIC_OK.value
                else:
                    license_id = "multiple"
                    scope = (
                        DeploymentScope.PERSONAL_INTERNAL_ONLY.value
                        if any(pair[1] == DeploymentScope.PERSONAL_INTERNAL_ONLY.value for pair in licenses)
                        else DeploymentScope.PUBLIC_OK.value
                    )

            envelope = {}

            def before_commit(total):
                envelope.update(Response(
                    result=result,
                    truncated=truncated,
                    meta=Meta(
                        tokens_saved=saved,
                        total_tokens_saved=total,
                        response_tokens=size // 4,
                        naive_tokens=raw // 4,
                        retrieval_engine=f"jmri-adapter/{backend_id}" if backend_id else "jmri-adapter",
                        timing_ms=round((time.monotonic() - started) * 1000, 3),
                        license_id=license_id,
                        deployment_scope=scope,
                        call_id=call_id,
                        licenses=licenses,
                    ),
                ).to_dict())
                self._emit(record, None)

            self._ledger.add(saved, before_commit=before_commit)
            self._calls.append(record)
            return envelope
        except Exception as exc:
            error = exc if isinstance(exc, JMRIError) else JMRIError(ErrorCode.INDEX_ERROR, "backend_error")
            status = "denied" if error.code in (
                ErrorCode.LICENSE_SCOPE_DENIED, ErrorCode.BACKEND_POLICY_VIOLATION
            ) else "error"
            record = CallRecord(call_id, op, backend_id, status, False)
            try:
                self._emit(record, error)
            except JMRIError:
                pass
            self._calls.append(record)
            try:
                total = self._ledger.read()
            except JMRIError:
                total = 0
            # Do not disclose license details of a denied backend.
            visible = tag if error.code != ErrorCode.LICENSE_SCOPE_DENIED else None
            if visible is None and backend_id is not None and error.code != ErrorCode.LICENSE_SCOPE_DENIED:
                try:
                    visible = self._gate(self._backends[backend_id])
                except Exception:
                    visible = None
            return Response(
                error=error,
                meta=Meta(
                    tokens_saved=0,
                    total_tokens_saved=total,
                    retrieval_engine=f"jmri-adapter/{backend_id}" if backend_id and visible else "jmri-adapter",
                    timing_ms=round((time.monotonic() - started) * 1000, 3),
                    license_id=visible.license_id if visible else None,
                    deployment_scope=DeploymentScope(visible.deployment_scope).value if visible else None,
                    call_id=call_id,
                ),
            ).to_dict()

    def _emit(self, record: CallRecord, error: JMRIError | None) -> None:
        if self._audit is None:
            return
        event = {
            "event": "router_call",
            "call_id": record.call_id,
            "operation": record.operation,
            "backend_id": record.backend_id,
            "status": record.status,
            "truncated": record.truncated,
            "error_code": error.code.value if error else None,
            "reason": error.reason if error else None,
        }
        try:
            self._audit(event)
        except Exception:
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "audit_error") from None

    def require_calls(
        self,
        required: Sequence[RequiredCall],
        *,
        call_ids: Sequence[str],
    ) -> tuple[CallRecord, ...]:
        """Fail closed unless each required call succeeded in the given call set.

        The caller supplies the call IDs belonging to the current workflow step,
        so a successful call from an earlier step cannot satisfy a new one.
        """
        with self._lock:
            if not required:
                raise JMRIError(ErrorCode.REQUIRED_CALL_SKIPPED, "required_call_skipped")
            wanted = set(call_ids)
            records = [r for r in self._calls if r.call_id in wanted]
            if len(records) != len(wanted):
                raise JMRIError(ErrorCode.REQUIRED_CALL_SKIPPED, "required_call_skipped")
            matched: list[CallRecord] = []
            used: set[str] = set()
            for need in required:
                try:
                    op = normalize_operation(need.operation)
                except (JMRIError, AttributeError):
                    raise JMRIError(ErrorCode.REQUIRED_CALL_SKIPPED, "required_call_skipped") from None
                found = next(
                    (
                        r for r in records
                        if r.call_id not in used
                        and r.status == "ok"
                        and r.operation == op
                        and (need.backend_id is None or r.backend_id == need.backend_id)
                    ),
                    None,
                )
                if found is None:
                    raise JMRIError(ErrorCode.REQUIRED_CALL_SKIPPED, "required_call_skipped")
                used.add(found.call_id)
                matched.append(found)
            return tuple(matched)
