//! AnyAgent Protocol v3 wire types, Ed25519 SPKI/PKCS8 DER helpers,
//! mutual Hub signature verification, and `anyagent://join/<token>` codec.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PROTOCOL_VERSION: u32 = 3;
pub const WS_CLOSE_REVOKED: u16 = 4403;
const JOIN_PREFIX: &str = "anyagent://join/";

// Standard ASN.1 DER prefixes for Ed25519 keys (RFC 8410)
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];
const ED25519_PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

#[derive(Debug, Clone)]
pub struct WorkerKeypair {
    pub signing: SigningKey,
}

impl WorkerKeypair {
    pub fn generate() -> Self {
        let mut seed = [0u8; 32];
        OsRng.fill_bytes(&mut seed);
        let signing = SigningKey::from_bytes(&seed);
        Self { signing }
    }

    pub fn from_pkcs8_hex(hex_str: &str) -> Result<Self, String> {
        let bytes = hex::decode(hex_str.trim()).map_err(|e| format!("invalid key hex: {e}"))?;
        let seed: [u8; 32] = if bytes.len() == 48 && bytes.starts_with(&ED25519_PKCS8_PREFIX) {
            bytes[16..48]
                .try_into()
                .map_err(|_| "invalid PKCS8 length".to_string())?
        } else if bytes.len() == 32 {
            bytes
                .try_into()
                .map_err(|_| "invalid Ed25519 seed length".to_string())?
        } else {
            return Err(format!(
                "unsupported Ed25519 private key length: {}",
                bytes.len()
            ));
        };
        Ok(Self {
            signing: SigningKey::from_bytes(&seed),
        })
    }

    pub fn pkcs8_der_hex(&self) -> String {
        let mut der = Vec::with_capacity(48);
        der.extend_from_slice(&ED25519_PKCS8_PREFIX);
        der.extend_from_slice(&self.signing.to_bytes());
        hex::encode(der)
    }

    pub fn spki_der_hex(&self) -> String {
        let mut der = Vec::with_capacity(44);
        der.extend_from_slice(&ED25519_SPKI_PREFIX);
        der.extend_from_slice(self.signing.verifying_key().as_bytes());
        hex::encode(der)
    }

    pub fn sign_challenge_hex(&self, challenge: &str) -> String {
        let payload = decode_hex_or_utf8(challenge);
        let sig: Signature = self.signing.sign(&payload);
        hex::encode(sig.to_bytes())
    }
}

pub fn random_nonce_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn decode_hex_or_utf8(s: &str) -> Vec<u8> {
    if !s.is_empty() && s.len() % 2 == 0 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        if let Ok(decoded) = hex::decode(s) {
            return decoded;
        }
    }
    s.as_bytes().to_vec()
}

pub fn fingerprint_from_spki_hex(public_key_hex: &str) -> Result<String, String> {
    let spki = hex::decode(public_key_hex.trim())
        .map_err(|e| format!("invalid hub public key hex: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&spki);
    Ok(hex::encode(hasher.finalize()))
}

pub fn verify_hub_signature(
    public_key_hex: &str,
    expected_fingerprint: &str,
    client_nonce: &str,
    signature_hex: &str,
) -> Result<(), String> {
    let actual_fp = fingerprint_from_spki_hex(public_key_hex)?;
    if actual_fp.to_lowercase() != expected_fingerprint.trim().to_lowercase() {
        return Err(format!(
            "Hub fingerprint mismatch (MITM blocked): expected {}, got {}",
            expected_fingerprint, actual_fp
        ));
    }
    let spki = hex::decode(public_key_hex.trim())
        .map_err(|e| format!("invalid hub SPKI hex: {e}"))?;
    if spki.len() != 44 || !spki.starts_with(&ED25519_SPKI_PREFIX) {
        return Err("Hub public key is not a valid Ed25519 SPKI DER key".into());
    }
    let raw_pk: [u8; 32] = spki[12..44]
        .try_into()
        .map_err(|_| "invalid Ed25519 public key length".to_string())?;
    let verifying = VerifyingKey::from_bytes(&raw_pk)
        .map_err(|e| format!("invalid Ed25519 public key: {e}"))?;

    let sig_bytes =
        hex::decode(signature_hex.trim()).map_err(|e| format!("invalid signature hex: {e}"))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "invalid Ed25519 signature length".to_string())?;
    let signature = Signature::from_bytes(&sig_arr);
    let payload = decode_hex_or_utf8(client_nonce);
    verifying
        .verify(&payload, &signature)
        .map_err(|_| "Hub Ed25519 signature verification failed".to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ParsedJoinUri {
    pub url: String,
    pub code: String,
    pub hub_fingerprint: String,
    pub ws_secret: Option<String>,
}

#[derive(Deserialize)]
struct RawJoinPayload {
    v: u32,
    url: String,
    code: String,
    fp: String,
    #[serde(default)]
    s: Option<String>,
    #[serde(default, rename = "wsSecret")]
    ws_secret: Option<String>,
}

pub fn parse_join_uri(uri: &str) -> Result<ParsedJoinUri, String> {
    let trimmed = uri.trim();
    let token = trimmed
        .strip_prefix(JOIN_PREFIX)
        .ok_or_else(|| format!("Invalid join URI: must start with \"{JOIN_PREFIX}\""))?;
    if token.is_empty() {
        return Err("Invalid join URI: missing payload".into());
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(token)
        .map_err(|e| format!("Invalid join URI base64url: {e}"))?;
    let raw: RawJoinPayload =
        serde_json::from_slice(&decoded).map_err(|e| format!("Invalid join URI JSON: {e}"))?;
    if raw.v != 1 {
        return Err(format!("Unsupported join URI version: {}", raw.v));
    }
    let parsed_url = url::Url::parse(&raw.url).map_err(|e| format!("Invalid hub URL: {e}"))?;
    if parsed_url.scheme() != "ws" && parsed_url.scheme() != "wss" {
        return Err(format!("Unsupported hub scheme: {}", parsed_url.scheme()));
    }
    if raw.fp.len() != 64 || !raw.fp.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid Hub fingerprint in join URI".into());
    }
    Ok(ParsedJoinUri {
        url: raw.url,
        code: raw.code,
        hub_fingerprint: raw.fp.to_lowercase(),
        ws_secret: raw.s.or(raw.ws_secret).filter(|s| !s.is_empty()),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDeclaration {
    pub name: String,
    pub binary: String,
    pub args: Vec<String>,
    pub description: String,
    pub capabilities: Vec<String>,
    #[serde(rename = "contextAware", skip_serializing_if = "Option::is_none")]
    pub context_aware: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub concurrency: Option<u32>,
    #[serde(rename = "resourceLock", skip_serializing_if = "Option::is_none")]
    pub resource_lock: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    #[serde(rename = "inputSchema", skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<serde_json::Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keypair_spki_pkcs8_and_hub_signature_roundtrip() {
        let kp = WorkerKeypair::generate();
        let pkcs8 = kp.pkcs8_der_hex();
        let spki = kp.spki_der_hex();
        let kp2 = WorkerKeypair::from_pkcs8_hex(&pkcs8).expect("reload pkcs8");
        assert_eq!(kp2.spki_der_hex(), spki);

        let fp = fingerprint_from_spki_hex(&spki).unwrap();
        let nonce = random_nonce_hex(16);
        let sig = kp.sign_challenge_hex(&nonce);
        verify_hub_signature(&spki, &fp, &nonce, &sig).expect("valid hub sig");

        let bad_fp = "0".repeat(64);
        assert!(verify_hub_signature(&spki, &bad_fp, &nonce, &sig).is_err());
    }

    #[test]
    fn join_uri_parses_v1_payload() {
        let fp = "a".repeat(64);
        let json = serde_json::json!({
            "v": 1,
            "url": "wss://hub.local:8080",
            "code": "ABCD1234",
            "fp": fp,
            "s": "mysecret"
        });
        let uri = format!(
            "anyagent://join/{}",
            URL_SAFE_NO_PAD.encode(json.to_string())
        );
        let parsed = parse_join_uri(&uri).expect("parse join uri");
        assert_eq!(parsed.url, "wss://hub.local:8080");
        assert_eq!(parsed.code, "ABCD1234");
        assert_eq!(parsed.hub_fingerprint, fp);
        assert_eq!(parsed.ws_secret.as_deref(), Some("mysecret"));
    }
}
