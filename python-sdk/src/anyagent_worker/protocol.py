"""Protocol v3 data structures & `anyagent://join/<token>` codec."""

from __future__ import annotations

import base64
import json
import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional
from urllib.parse import urlparse

PROTOCOL_VERSION = 3
CLOSE_CODE_REVOKED = 4403
CLOSE_CODE_SUPERSEDED = 4409

_AGENT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
_FINGERPRINT_RE = re.compile(r"^[a-fA-F0-9]{64}$")


@dataclass(frozen=True)
class JoinOffer:
    url: str
    code: str
    hub_fingerprint: str
    ws_secret: Optional[str] = None


def parse_join_uri(uri: str) -> JoinOffer:
    prefix = "anyagent://join/"
    trimmed = uri.strip()
    if not trimmed.startswith(prefix):
        raise ValueError(f"Invalid join URI: expected prefix '{prefix}'")
    token = trimmed[len(prefix) :].strip()
    if not token:
        raise ValueError("Join URI token is empty")
    padding = "=" * (-len(token) % 4)
    raw = json.loads(base64.urlsafe_b64decode(token + padding).decode("utf-8"))
    if not isinstance(raw, dict) or raw.get("v") != 1:
        raise ValueError("Unsupported or malformed join URI version")
    url = raw.get("url")
    code = raw.get("code")
    fp = raw.get("fp")
    if not isinstance(url, str) or not url.startswith(("ws://", "wss://")):
        raise ValueError("Join URI url must start with ws:// or wss://")
    if not isinstance(code, str) or not code:
        raise ValueError("Join URI missing pairing code")
    if not isinstance(fp, str) or not _FINGERPRINT_RE.match(fp):
        raise ValueError("Join URI hub fingerprint must be 64 hex characters")
    ws_secret = raw.get("s") or raw.get("wsSecret")
    return JoinOffer(
        url=url,
        code=code,
        hub_fingerprint=fp.lower(),
        ws_secret=ws_secret if isinstance(ws_secret, str) and ws_secret else None,
    )


def is_loopback_ws_url(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().strip("[]")
    return host in ("localhost", "127.0.0.1", "::1")


@dataclass
class AgentSpec:
    name: str
    handler: Callable[[Any], Awaitable[Optional[str]]]
    description: str = ""
    capabilities: List[str] = field(default_factory=list)
    driver: str = "http"
    concurrency: int = 1
    resource_lock: Optional[str] = None
    sandbox: str = "standard"
    context_aware: bool = True
    input_schema: Optional[Dict[str, Any]] = None

    def __post_init__(self) -> None:
        if not _AGENT_NAME_RE.match(self.name):
            raise ValueError(f"Invalid agent name '{self.name}'")
        if self.concurrency < 1:
            self.concurrency = 1

    def to_wire_declaration(self) -> Dict[str, Any]:
        decl: Dict[str, Any] = {
            "name": self.name,
            "binary": "python3",
            "args": ["-m", "anyagent_worker", self.name],
            "description": self.description or self.name,
            "capabilities": list(self.capabilities),
            "contextAware": self.context_aware,
            "driver": self.driver,
            "concurrency": self.concurrency,
            "sandbox": self.sandbox,
        }
        if self.resource_lock:
            decl["resourceLock"] = self.resource_lock
        if self.input_schema:
            decl["inputSchema"] = self.input_schema
        return decl
