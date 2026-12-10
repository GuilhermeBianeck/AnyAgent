"""Ed25519 mutual authentication & credential storage compatible with AnyAgent Hub (Node crypto SPKI/PKCS8 DER hex)."""

from __future__ import annotations

import hashlib
import os
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


@dataclass(frozen=True)
class KeyPair:
    private_key_hex: str  # PKCS#8 DER hex
    public_key_hex: str   # SPKI DER hex

    def sign_challenge(self, challenge_hex: str) -> str:
        priv = serialization.load_der_private_key(bytes.fromhex(self.private_key_hex), password=None)
        if not isinstance(priv, Ed25519PrivateKey):
            raise TypeError("Expected Ed25519 private key")
        payload = _decode_nonce_bytes(challenge_hex)
        return priv.sign(payload).hex()


def _decode_nonce_bytes(nonce: str) -> bytes:
    if len(nonce) % 2 == 0 and all(c in "0123456789abcdefABCDEF" for c in nonce) and nonce:
        return bytes.fromhex(nonce)
    return nonce.encode("utf-8")


def generate_keypair() -> KeyPair:
    priv = Ed25519PrivateKey.generate()
    priv_der = priv.private_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    pub_der = priv.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return KeyPair(private_key_hex=priv_der.hex(), public_key_hex=pub_der.hex())


def keypair_from_private_hex(private_key_hex: str) -> KeyPair:
    priv = serialization.load_der_private_key(bytes.fromhex(private_key_hex), password=None)
    if not isinstance(priv, Ed25519PrivateKey):
        raise TypeError("Expected Ed25519 private key")
    pub_der = priv.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return KeyPair(private_key_hex=private_key_hex.lower(), public_key_hex=pub_der.hex())


def fingerprint_from_spki_hex(public_key_hex: str) -> str:
    return hashlib.sha256(bytes.fromhex(public_key_hex)).hexdigest()


def verify_hub_signature(
    hub_public_key_hex: str,
    expected_fingerprint: str,
    client_nonce: str,
    signature_hex: str,
) -> bool:
    """Verify Hub's Ed25519 signature over clientNonce AND check pinned SPKI SHA-256 fingerprint."""
    try:
        actual_fp = fingerprint_from_spki_hex(hub_public_key_hex).lower()
        if actual_fp != expected_fingerprint.strip().lower():
            return False
        pub = serialization.load_der_public_key(bytes.fromhex(hub_public_key_hex))
        if not isinstance(pub, Ed25519PublicKey):
            return False
        pub.verify(bytes.fromhex(signature_hex), _decode_nonce_bytes(client_nonce))
        return True
    except (ValueError, TypeError, InvalidSignature):
        return False


def save_credentials_env(
    path: Path,
    *,
    node_id: Optional[str] = None,
    private_key_hex: Optional[str] = None,
    hub_fingerprint: Optional[str] = None,
    hub_url: Optional[str] = None,
    ws_secret: Optional[str] = None,
) -> None:
    """Persist worker credentials non-destructively with owner-only 0600 permissions."""
    existing_lines: list[str] = []
    if path.exists():
        existing_lines = path.read_text(encoding="utf-8").splitlines()

    updates: dict[str, str] = {}
    if node_id:
        updates["NODE_ID"] = node_id
    if private_key_hex:
        updates["PRIVATE_KEY_HEX"] = private_key_hex
    if hub_fingerprint:
        updates["HUB_FINGERPRINT"] = hub_fingerprint
    if hub_url:
        updates["HUB_URL"] = hub_url
    if ws_secret:
        updates["WS_SECRET"] = ws_secret

    seen: set[str] = set()
    out_lines: list[str] = []
    for line in existing_lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in updates:
                out_lines.append(f"{key}={updates[key]}")
                seen.add(key)
                continue
        out_lines.append(line)

    for key, val in updates.items():
        if key not in seen:
            out_lines.append(f"{key}={val}")

    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, ("\n".join(out_lines) + "\n").encode("utf-8"))
    finally:
        os.close(fd)
    try:
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass
