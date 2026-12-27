# SPDX-License-Identifier: MIT
"""jMRI v1.0 contract, routing, accounting, and license tests."""

import json

import pytest

from conftest import INTERNAL, MIT, STAMP, FakeBackend
from jmri_adapter.license_policy import CallerPolicy, DeploymentScope, KNOWN_LICENSES, LicenseTag
from jmri_adapter.protocol import (
    STANDARD_ERROR_CODES,
    DiscoverRequest,
    ErrorCode,
    JMRIError,
    Meta,
    canonical_json,
    parse_request,
)
from jmri_adapter.router import RequiredCall, RetrievalBackend, Router
from jmri_adapter.sidecar import BackendResponse

ID = "notes.md::Intro#section"


def assert_envelope(response):
    assert ("result" in response) != ("error" in response)
    meta = response["_meta"]
    for key in ("tokens_saved", "total_tokens_saved"):
        assert type(meta[key]) is int and meta[key] >= 0
    assert type(response["truncated"]) is bool
    assert meta["retrieval_version"] == "1.0"
    assert meta["trust"] == "untrusted"
    if "error" in response:
        assert meta["tokens_saved"] == 0
        assert set(response["error"]) == {"code", "message", "detail"}
        assert response["error"]["code"] in {c.value for c in ErrorCode}
    json.dumps(response)


def test_four_operations(router, fake):
    assert isinstance(fake, RetrievalBackend)
    discovered = router.list_repos()
    searched = router.search("local/notes", "Intro")
    retrieved = router.retrieve("local/notes", searched["result"][0]["id"], verify=True, context_lines=2)
    metadata = router.metadata("local/notes")
    item_meta = router.metadata("local/notes", id=ID)
    for response in (discovered, searched, retrieved, metadata, item_meta):
        assert_envelope(response)
        assert "error" not in response
    assert discovered["result"][0]["repo"] == "local/notes"
    assert retrieved["result"]["content"] == "Synthetic content."
    assert metadata["result"]["file_count"] == 1
    assert item_meta["result"]["id"] == ID
    assert searched["_meta"]["license_id"] == "MIT"
    assert [op for op, _ in fake.calls] == ["list_repos", "search", "retrieve", "metadata", "metadata"]
    assert fake.calls[1][1].max_results == 10


@pytest.mark.parametrize("entry", [
    {"repo": "local/notes", "indexed_at": STAMP},
    {"id": "local/notes", "name": "Notes", "indexed_at": STAMP},
    {"repo": "local/notes", "id": "local/notes", "name": "Notes", "indexed_at": STAMP},
])
def test_discover_dual_fields(router, fake, entry):
    fake.overrides["list_repos"] = BackendResponse([entry])
    result = router.discover()["result"][0]
    assert result["id"] == result["repo"] == "local/notes"
    assert result["name"] == entry.get("name", "local/notes")
    assert result["indexed_at"] == STAMP
    assert result["backend"]["backend_id"] == "fake"


@pytest.mark.parametrize("entry", [
    {"repo": "local/notes", "id": "local/other", "indexed_at": STAMP},
    {"repo": "local/other", "indexed_at": STAMP},
    {"repo": "local/notes"},
    {"repo": "local/notes", "indexed_at": "yesterday"},
])
def test_discover_rejects_inconsistent_entries(router, fake, entry):
    fake.overrides["list_repos"] = BackendResponse([entry])
    assert router.list_repos()["error"]["code"] == "INDEX_ERROR"


def test_empty_results(tmp_path, router, fake):
    assert Router(tmp_path / "empty.json").list_repos()["result"] == []
    fake.overrides["search"] = BackendResponse([])
    assert router.search("local/notes", "nothing")["result"] == []
    fake.overrides["list_repos"] = BackendResponse([])
    assert router.list_repos()["result"] == []


@pytest.mark.parametrize("operation,params,code", [
    ("unknown", {}, "INVALID_REQUEST"),
    ("list_repos", {"repo": "local/notes"}, "INVALID_REQUEST"),
    ("search", {"query": "x"}, "INVALID_REQUEST"),
    ("search", {"repo": "../private", "query": "x"}, "INVALID_REPO"),
    ("search", {"repo": "/etc", "query": "x"}, "INVALID_REPO"),
    ("search", {"repo": "local/notes", "query": ""}, "INVALID_REQUEST"),
    ("search", {"repo": "local/notes", "query": "x" * 1001}, "INVALID_REQUEST"),
    ("search", {"repo": "local/notes", "query": "x", "max_results": True}, "INVALID_REQUEST"),
    ("search", {"repo": "local/notes", "query": "x", "max_results": 0}, "INVALID_REQUEST"),
    ("search", {"repo": "local/notes", "query": "x", "max_results": 101}, "INVALID_REQUEST"),
    ("search", {"repo": "local/notes", "query": "x", "deployment_scope": "personal_internal_only"}, "INVALID_REQUEST"),
    ("retrieve", {"repo": "local/notes", "id": ""}, "INVALID_ID"),
    ("retrieve", {"repo": "local/notes", "id": ID, "verify": "yes"}, "INVALID_REQUEST"),
    ("retrieve", {"repo": "local/notes", "id": ID, "context_lines": -1}, "INVALID_REQUEST"),
    ("metadata", {"repo": "local/missing"}, "NOT_FOUND"),
    ("metadata", ["local/notes"], "INVALID_REQUEST"),
])
def test_invalid_requests_do_not_reach_backend(router, fake, operation, params, code):
    response = router.dispatch(operation, params)
    assert_envelope(response)
    assert response["error"]["code"] == code
    assert fake.calls == []


@pytest.mark.parametrize("field", ["source", "content", "body", "text"])
def test_search_returns_stubs_only(router, fake, field):
    fake.overrides["search"] = BackendResponse([
        {"id": ID, "kind": "section", "name": "Intro", "file": "notes.md", field: "full text"}
    ])
    assert router.search("local/notes", "x")["error"]["code"] == "INDEX_ERROR"


@pytest.mark.parametrize("code", sorted(STANDARD_ERROR_CODES))
def test_standard_errors(router, fake, code):
    fake.failure = JMRIError(code)
    response = router.retrieve("local/notes", ID)
    assert_envelope(response)
    assert response["error"]["code"] == code


def test_unexpected_exception_is_sanitized(router, fake):
    fake.failure = RuntimeError("secret query and private path")
    response = router.search("local/notes", "x")
    assert_envelope(response)
    assert response["error"]["code"] == "INDEX_ERROR"
    assert "secret" not in json.dumps(response)


@pytest.mark.parametrize("operation", ["list_repos", "search", "retrieve", "metadata"])
def test_truncation_propagates_for_all_operations(router, fake, operation):
    calls = {
        "list_repos": lambda: router.list_repos(),
        "search": lambda: router.search("local/notes", "x"),
        "retrieve": lambda: router.retrieve("local/notes", ID),
        "metadata": lambda: router.metadata("local/notes"),
    }
    original = calls[operation]()
    assert original["truncated"] is False
    result = original["result"]
    if operation == "list_repos":
        result = [{k: v for k, v in result[0].items() if k != "backend"}]
    fake.overrides[operation] = BackendResponse(result, truncated=True)
    response = calls[operation]()
    assert response["truncated"] is True
    assert router.calls[-1].truncated is True


def test_router_and_nested_truncation(router, fake):
    hit = {"id": ID, "kind": "section", "name": "Intro", "file": "notes.md"}
    fake.overrides["search"] = BackendResponse([hit, dict(hit, id="notes.md::Other#section")])
    response = router.search("local/notes", "x", max_results=1)
    assert len(response["result"]) == 1
    assert response["truncated"] is True

    fake.overrides["retrieve"] = BackendResponse(
        {"id": ID, "kind": "table", "file": "db.sqlite", "content": "[1, 2]", "truncated": True}
    )
    assert router.retrieve("local/notes", ID)["truncated"] is True

    fake.overrides["retrieve"] = BackendResponse(
        {"id": ID, "kind": "table", "file": "db.sqlite", "content": "[]", "truncated": "yes"}
    )
    assert router.retrieve("local/notes", ID)["error"]["code"] == "INDEX_ERROR"


def test_mismatched_backend_results_fail(router, fake):
    fake.overrides["retrieve"] = BackendResponse(
        {"id": "other", "kind": "section", "file": "notes.md", "content": "x"}
    )
    assert router.retrieve("local/notes", ID)["error"]["code"] == "INDEX_ERROR"
    fake.overrides["metadata"] = BackendResponse({"repo": "local/other", "indexed_at": STAMP})
    assert router.metadata("local/notes")["error"]["code"] == "INDEX_ERROR"
    fake.overrides["metadata"] = {"result": {}, "_meta": {"tokens_saved": 100}}
    assert router.metadata("local/notes")["error"]["code"] == "INDEX_ERROR"


def test_token_accounting_is_adapter_owned_and_persistent(tmp_path, fake):
    corpus = tmp_path / "corpus.txt"
    corpus.write_bytes(b"a" * 4000)
    ledger = tmp_path / "ledger.json"
    r = Router(ledger)
    r.register(fake, ["local/notes"], baseline_paths={"local/notes": [str(corpus), str(corpus)]})
    first = r.retrieve("local/notes", ID)
    expected = (4000 - len(canonical_json(first["result"]))) // 4
    assert first["_meta"]["tokens_saved"] == expected
    assert first["_meta"]["total_tokens_saved"] == expected

    second = r.retrieve("local/notes", ID)
    assert second["_meta"]["total_tokens_saved"] == 2 * expected

    restarted = Router(ledger)
    restarted.register(fake, ["local/notes"])
    third = restarted.retrieve("local/notes", ID)
    assert third["_meta"]["tokens_saved"] == 0
    assert third["_meta"]["total_tokens_saved"] == 2 * expected

    corpus.write_bytes(b"a")
    small = r.retrieve("local/notes", ID)
    assert small["_meta"]["tokens_saved"] == 0

    fake.failure = JMRIError(ErrorCode.NOT_FOUND)
    error = r.retrieve("local/notes", ID)
    assert error["_meta"]["tokens_saved"] == 0
    assert error["_meta"]["total_tokens_saved"] == 2 * expected


@pytest.mark.parametrize("content", ["broken", '{"total_tokens_saved": -1}', '{"total_tokens_saved": true}'])
def test_corrupt_ledger_fails_closed(tmp_path, fake, content):
    ledger = tmp_path / "ledger.json"
    ledger.write_text(content)
    r = Router(ledger)
    r.register(fake, ["local/notes"])
    response = r.list_repos()
    assert response["error"]["detail"]["reason"] == "ledger_error"
    assert "result" not in response


def test_meta_requires_nonnegative_integers():
    with pytest.raises(JMRIError):
        Meta(tokens_saved=-1, total_tokens_saved=0)
    with pytest.raises(JMRIError):
        Meta(tokens_saved=True, total_tokens_saved=0)


@pytest.mark.parametrize("backend_id", ["mineru", "jcodemunch", "context-mode"])
def test_restricted_backends_denied_without_fallback(tmp_path, backend_id):
    restricted = FakeBackend(backend_id, "local/restricted", KNOWN_LICENSES[backend_id])
    public = FakeBackend("public", "local/public", MIT)
    r = Router(tmp_path / "ledger.json")
    r.register(restricted, ["local/restricted"])
    r.register(public, ["local/public"])

    discovered = r.list_repos()
    assert [e["repo"] for e in discovered["result"]] == ["local/public"]
    for response in (
        r.search("local/restricted", "x"),
        r.retrieve("local/restricted", ID),
        r.metadata("local/restricted"),
    ):
        assert_envelope(response)
        assert response["error"]["code"] == "LICENSE_SCOPE_DENIED"
        assert "license_id" not in response["_meta"]
    assert restricted.calls == []
    assert [op for op, _ in public.calls] == ["list_repos"]

    internal = Router(tmp_path / "internal.json", policy=INTERNAL)
    internal.register(restricted, ["local/restricted"])
    assert "result" in internal.search("local/restricted", "x")

    commercial = Router(
        tmp_path / "commercial.json",
        policy=CallerPolicy(DeploymentScope.PERSONAL_INTERNAL_ONLY, commercial=True),
    )
    commercial.register(restricted, ["local/restricted"])
    assert commercial.search("local/restricted", "x")["error"]["code"] == "LICENSE_SCOPE_DENIED"


@pytest.mark.parametrize("backend_id", ["mineru", "jcodemunch", "jcodemunch-mcp", "context_mode"])
def test_known_restricted_backend_cannot_be_relabeled(tmp_path, backend_id):
    r = Router(tmp_path / "ledger.json", policy=INTERNAL)
    with pytest.raises(JMRIError) as exc:
        r.register(FakeBackend(backend_id, tag=MIT), ["local/notes"])
    assert exc.value.code == ErrorCode.LICENSE_SCOPE_DENIED


@pytest.mark.parametrize("args", [
    ("MIT", "unknown", True),
    ("", "public_ok", True),
    ("Elastic-2.0", "public_ok", False),
    ("LicenseRef-jCodeMunch-Dual-Use-1", "public_ok", False),
    ("MIT", "public_ok", "yes"),
])
def test_invalid_license_tags(args):
    with pytest.raises(JMRIError):
        LicenseTag(*args)


def test_missing_or_changed_license_fails_closed(router, fake):
    assert not CallerPolicy().allows(None)
    fake.license_tag = None
    assert router.search("local/notes", "x")["error"]["code"] == "LICENSE_SCOPE_DENIED"
    assert fake.calls == []
    with pytest.raises(JMRIError):
        CallerPolicy("invalid")


def test_registration_conflicts(router):
    with pytest.raises(JMRIError):
        router.register(FakeBackend(), ["local/other"])
    with pytest.raises(JMRIError):
        router.register(FakeBackend("other"), ["local/notes"])


def test_discovery_failure_does_not_return_partial_results(router, fake):
    other = FakeBackend("other", "local/other")
    other.failure = JMRIError(ErrorCode.NOT_INDEXED)
    router.register(other, ["local/other"])
    response = router.list_repos()
    assert response["error"]["code"] == "NOT_INDEXED"
    assert "result" not in response


def test_response_cap(tmp_path, fake):
    r = Router(tmp_path / "ledger.json", max_response_bytes=10)
    r.register(fake, ["local/notes"])
    assert r.retrieve("local/notes", ID)["error"]["detail"]["reason"] == "output_limit"


def test_traceability_requires_successful_current_calls(router, fake):
    first = router.search("local/notes", "x")
    second = router.retrieve("local/notes", ID)
    ids = [first["_meta"]["call_id"], second["_meta"]["call_id"]]
    required = [RequiredCall("search", "fake"), RequiredCall("retrieve", "fake")]
    records = router.require_calls(required, call_ids=ids)
    assert [(r.call_id, r.operation, r.backend_id, r.status, r.truncated) for r in records] == [
        (ids[0], "search", "fake", "ok", False),
        (ids[1], "retrieve", "fake", "ok", False),
    ]
    with pytest.raises(JMRIError):
        router.require_calls(required, call_ids=ids[:1])
    with pytest.raises(JMRIError):
        router.require_calls(required, call_ids=[])
    with pytest.raises(JMRIError):
        router.require_calls([], call_ids=ids)
    with pytest.raises(JMRIError):
        router.require_calls([RequiredCall("search")], call_ids=["unknown"])

    fake.failure = JMRIError(ErrorCode.NOT_FOUND)
    failed = router.search("local/notes", "x")
    with pytest.raises(JMRIError) as exc:
        router.require_calls([RequiredCall("search")], call_ids=[failed["_meta"]["call_id"]])
    assert exc.value.code == ErrorCode.REQUIRED_CALL_SKIPPED


def test_router_audit_is_metadata_only(tmp_path, fake):
    events = []
    r = Router(tmp_path / "ledger.json", audit=events.append)
    r.register(fake, ["local/notes"])
    r.search("local/notes", "TOP-SECRET-QUERY")
    r.retrieve("local/notes", ID)
    r.search("local/unknown", "TOP-SECRET-QUERY")
    text = json.dumps(events)
    for secret in ("TOP-SECRET-QUERY", "Synthetic content", "local/notes", ID, str(tmp_path)):
        assert secret not in text
    assert len(events) == 3


def test_router_audit_failure_withholds_result(tmp_path, fake):
    def fail(event):
        raise RuntimeError("audit unavailable")

    r = Router(tmp_path / "ledger.json", audit=fail)
    r.register(fake, ["local/notes"])
    response = r.list_repos()
    assert "result" not in response
    assert response["error"]["detail"]["reason"] == "audit_error"
    assert r.calls[-1].status == "error"


def test_discover_alias():
    assert parse_request("discover") == DiscoverRequest()
