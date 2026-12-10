import CryptoKit
import Foundation

/// Opaque `anyagent-e2e-v1` zero-knowledge wakeup envelope
/// (`X25519` + `HKDF-SHA256` + `AES-256-GCM`).
/// Byte-for-byte compatible with AnyAgent Hub's `hub/src/plugins/blind-relay.ts`.
public struct BlindRelayEnvelope: Codable, Sendable, Equatable {
    public let v: Int
    public let alg: String
    public let epk: String
    public let nonce: String
    public let ciphertext: String
    public let tag: String

    public init(v: Int = 1, alg: String = "X25519-HKDF-SHA256-AES256GCM", epk: String, nonce: String, ciphertext: String, tag: String) {
        self.v = v
        self.alg = alg
        self.epk = epk
        self.nonce = nonce
        self.ciphertext = ciphertext
        self.tag = tag
    }
}

public struct WakeupPayload: Codable, Sendable, Equatable {
    public let kind: String
    public let taskId: String?
    public let agent: String?
    public let intent: String?
    public let nodeId: String?
    public let alias: String?
    public let ts: String?
}

public enum BlindRelayError: Error, Equatable {
    case unsupportedVersion(Int)
    case unsupportedAlgorithm(String)
    case invalidBase64Url
    case invalidKeyLength
    case decryptionFailed
}

public enum BlindRelayCrypto {
    public static func base64UrlEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func base64UrlDecode(_ string: String) throws -> Data {
        var s = string
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = s.count % 4
        if rem != 0 { s.append(String(repeating: "=", count: 4 - rem)) }
        guard let data = Data(base64Encoded: s) else {
            throw BlindRelayError.invalidBase64Url
        }
        return data
    }

    public static func generateKeyPair() -> (privateKeyBase64Url: String, publicKeyBase64Url: String) {
        let priv = Curve25519.KeyAgreement.PrivateKey()
        return (
            base64UrlEncode(priv.rawRepresentation),
            base64UrlEncode(priv.publicKey.rawRepresentation)
        )
    }

    public static func deriveChannelId(recipientPublicKeyBase64Url: String) throws -> String {
        let rawPub = try base64UrlDecode(recipientPublicKeyBase64Url)
        guard rawPub.count == 32 else { throw BlindRelayError.invalidKeyLength }
        var input = Data("anyagent-channel-v1:".utf8)
        input.append(rawPub)
        let digest = SHA256.hash(data: input)
        return digest.map { String(format: "%02x", $0) }.joined().prefix(32).description
    }

    public static func encrypt(
        plaintext: Data,
        recipientPublicKeyBase64Url: String,
        channelId: String
    ) throws -> BlindRelayEnvelope {
        let recipientRaw = try base64UrlDecode(recipientPublicKeyBase64Url)
        guard recipientRaw.count == 32 else { throw BlindRelayError.invalidKeyLength }
        let recipientKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: recipientRaw)

        let eph = Curve25519.KeyAgreement.PrivateKey()
        let epkRaw = eph.publicKey.rawRepresentation
        let shared = try eph.sharedSecretFromKeyAgreement(with: recipientKey)
        let aesKey = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: epkRaw,
            sharedInfo: Data("anyagent-blind-relay-v1:\(channelId)".utf8),
            outputByteCount: 32
        )

        let nonce = AES.GCM.Nonce()
        let aad = Data("anyagent-e2e-v1:\(channelId)".utf8)
        let sealed = try AES.GCM.seal(plaintext, using: aesKey, nonce: nonce, authenticating: aad)
        return BlindRelayEnvelope(
            epk: base64UrlEncode(epkRaw),
            nonce: base64UrlEncode(Data(nonce)),
            ciphertext: base64UrlEncode(sealed.ciphertext),
            tag: base64UrlEncode(sealed.tag)
        )
    }

    public static func decrypt(
        envelope: BlindRelayEnvelope,
        recipientPrivateKeyBase64Url: String,
        channelId: String
    ) throws -> Data {
        guard envelope.v == 1 else { throw BlindRelayError.unsupportedVersion(envelope.v) }
        guard envelope.alg == "X25519-HKDF-SHA256-AES256GCM" else {
            throw BlindRelayError.unsupportedAlgorithm(envelope.alg)
        }
        let privRaw = try base64UrlDecode(recipientPrivateKeyBase64Url)
        let epkRaw = try base64UrlDecode(envelope.epk)
        guard privRaw.count == 32, epkRaw.count == 32 else {
            throw BlindRelayError.invalidKeyLength
        }
        let privKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: privRaw)
        let epkKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: epkRaw)

        let shared = try privKey.sharedSecretFromKeyAgreement(with: epkKey)
        let aesKey = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: epkRaw,
            sharedInfo: Data("anyagent-blind-relay-v1:\(channelId)".utf8),
            outputByteCount: 32
        )

        let nonceData = try base64UrlDecode(envelope.nonce)
        let ctData = try base64UrlDecode(envelope.ciphertext)
        let tagData = try base64UrlDecode(envelope.tag)
        let box = try AES.GCM.SealedBox(
            nonce: AES.GCM.Nonce(data: nonceData),
            ciphertext: ctData,
            tag: tagData
        )
        let aad = Data("anyagent-e2e-v1:\(channelId)".utf8)
        do {
            return try AES.GCM.open(box, using: aesKey, authenticating: aad)
        } catch {
            throw BlindRelayError.decryptionFailed
        }
    }
}
