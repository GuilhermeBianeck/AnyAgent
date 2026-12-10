"""AnyAgent Protocol v3 Async Python Worker SDK."""

from .crypto import (
    KeyPair,
    fingerprint_from_spki_hex,
    generate_keypair,
    keypair_from_private_hex,
    save_credentials_env,
    verify_hub_signature,
)
from .protocol import (
    CLOSE_CODE_REVOKED,
    CLOSE_CODE_SUPERSEDED,
    PROTOCOL_VERSION,
    AgentSpec,
    JoinOffer,
    parse_join_uri,
)
from .worker import TaskHandle, Worker

__all__ = [
    "AgentSpec",
    "CLOSE_CODE_REVOKED",
    "CLOSE_CODE_SUPERSEDED",
    "JoinOffer",
    "KeyPair",
    "PROTOCOL_VERSION",
    "TaskHandle",
    "Worker",
    "fingerprint_from_spki_hex",
    "generate_keypair",
    "keypair_from_private_hex",
    "parse_join_uri",
    "save_credentials_env",
    "verify_hub_signature",
]
__version__ = "0.3.0"
