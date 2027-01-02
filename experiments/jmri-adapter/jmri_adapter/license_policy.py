# SPDX-License-Identifier: MIT
"""License tags and fail-closed deployment-scope policy."""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import Enum
from types import MappingProxyType
from typing import Any

from .protocol import ErrorCode, JMRIError


class DeploymentScope(str, Enum):
    PUBLIC_OK = "public_ok"
    PERSONAL_INTERNAL_ONLY = "personal_internal_only"


# Only these permissive licenses may be declared public_ok.
PUBLIC_LICENSES = frozenset(
    {"MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"}
)


@dataclass(frozen=True)
class LicenseTag:
    license_id: str
    deployment_scope: DeploymentScope
    commercial_allowed: bool
    notes: str = ""

    def __post_init__(self) -> None:
        if not isinstance(self.license_id, str) or not re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9.+-]{0,127}", self.license_id
        ):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        try:
            scope = DeploymentScope(self.deployment_scope)
        except (ValueError, TypeError):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied") from None
        if not isinstance(self.commercial_allowed, bool) or not isinstance(self.notes, str):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        if scope == DeploymentScope.PUBLIC_OK and self.license_id not in PUBLIC_LICENSES:
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        object.__setattr__(self, "deployment_scope", scope)

    def to_dict(self) -> dict[str, Any]:
        return {
            "license_id": self.license_id,
            "deployment_scope": DeploymentScope(self.deployment_scope).value,
            "commercial_allowed": self.commercial_allowed,
            "notes": self.notes,
        }


_P = DeploymentScope.PERSONAL_INTERNAL_ONLY
_U = DeploymentScope.PUBLIC_OK

# Declarative policy only. No backend code is included.
KNOWN_LICENSES = MappingProxyType(
    {
        "qmd": LicenseTag("MIT", _U, True, "External backend; not bundled."),
        "dbhub": LicenseTag("MIT", _U, True, "External backend; not bundled."),
        "context-mode": LicenseTag(
            "Elastic-2.0", _P, False, "Personal or internal use; do not offer as a hosted service."
        ),
        "mineru": LicenseTag(
            "LicenseRef-MinerU-Open-Source-License", _P, False,
            "Restricted to personal and internal use by deployment policy.",
        ),
        "jcodemunch": LicenseTag(
            "LicenseRef-jCodeMunch-Dual-Use-1", _P, False,
            "Dual-Use v1.3; non-commercial use only without a paid license.",
        ),
    }
)


def _canonical_backend(backend_id: str) -> str:
    return re.sub(r"[^a-z0-9]", "", backend_id.lower())


def check_known_backend(backend_id: str, tag: LicenseTag) -> None:
    """Prevent a known restricted backend from being relabeled as public."""
    if not isinstance(backend_id, str) or not isinstance(tag, LicenseTag):
        raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
    name = _canonical_backend(backend_id)
    for known, required in KNOWN_LICENSES.items():
        key = _canonical_backend(known)
        if required.deployment_scope != _P:
            continue
        # Match the canonical name and common package-name variants.
        if key in name:
            if (
                tag.deployment_scope != _P
                or tag.license_id != required.license_id
                or (tag.commercial_allowed and not required.commercial_allowed)
            ):
                raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")


@dataclass(frozen=True)
class CallerPolicy:
    """Caller permissions. The default is the most restrictive public scope."""

    deployment_scope: DeploymentScope = DeploymentScope.PUBLIC_OK
    commercial: bool = False

    def __post_init__(self) -> None:
        try:
            scope = DeploymentScope(self.deployment_scope)
        except (ValueError, TypeError):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied") from None
        if not isinstance(self.commercial, bool):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        object.__setattr__(self, "deployment_scope", scope)

    def allows(self, tag: Any, backend_id: str | None = None) -> bool:
        try:
            self.enforce(tag, backend_id)
        except JMRIError:
            return False
        return True

    def enforce(self, tag: Any, backend_id: str | None = None) -> None:
        if not isinstance(tag, LicenseTag):
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        # Revalidate in case the tag was altered through low-level mutation.
        LicenseTag(tag.license_id, tag.deployment_scope, tag.commercial_allowed, tag.notes)
        if backend_id is not None:
            check_known_backend(backend_id, tag)
        if self.deployment_scope == DeploymentScope.PUBLIC_OK:
            if tag.deployment_scope != DeploymentScope.PUBLIC_OK:
                raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        elif self.deployment_scope != DeploymentScope.PERSONAL_INTERNAL_ONLY:
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
        if self.commercial and not tag.commercial_allowed:
            raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
