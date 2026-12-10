package dev.anyagent.companion

import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Kotlin/JVM/Android zero-knowledge `anyagent-e2e-v1` codec
 * (`X25519` + `HKDF-SHA256` + `AES-256-GCM`), byte-for-byte compatible
 * with AnyAgent Hub (`hub/src/plugins/blind-relay.ts`) and Apple CryptoKit.
 */
data class BlindRelayEnvelope(
    val v: Int = 1,
    val alg: String = "X25519-HKDF-SHA256-AES256GCM",
    val epk: String,
    val nonce: String,
    val ciphertext: String,
    val tag: String,
)

object BlindRelayCrypto {
    private val X25519_SPKI_PREFIX = byteArrayOf(
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00
    )
    private val X25519_PKCS8_PREFIX = byteArrayOf(
        0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
    )
    private val b64Enc = Base64.getUrlEncoder().withoutPadding()
    private val b64Dec = Base64.getUrlDecoder()

    fun generateKeyPair(): Pair<String, String> {
        val kpg = KeyPairGenerator.getInstance("X25519")
        val kp = kpg.generateKeyPair()
        val privRaw = kp.private.encoded.takeLast(32).toByteArray()
        val pubRaw = kp.public.encoded.takeLast(32).toByteArray()
        return b64Enc.encodeToString(privRaw) to b64Enc.encodeToString(pubRaw)
    }

    fun deriveChannelId(recipientPubBase64Url: String): String {
        val rawPub = b64Dec.decode(recipientPubBase64Url.trim())
        require(rawPub.size == 32) { "Expected 32-byte raw X25519 public key" }
        val md = MessageDigest.getInstance("SHA-256")
        md.update("anyagent-channel-v1:".toByteArray(Charsets.UTF_8))
        md.update(rawPub)
        return md.digest().joinToString("") { "%02x".format(it) }.substring(0, 32)
    }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int = 32): ByteArray {
        val macExtract = Mac.getInstance("HmacSHA256")
        macExtract.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = macExtract.doFinal(ikm)

        val macExpand = Mac.getInstance("HmacSHA256")
        macExpand.init(SecretKeySpec(prk, "HmacSHA256"))
        macExpand.update(info)
        macExpand.update(1.toByte())
        return macExpand.doFinal().copyOf(length)
    }

    fun decrypt(
        envelope: BlindRelayEnvelope,
        recipientPrivBase64Url: String,
        channelId: String,
    ): String {
        require(envelope.v == 1 && envelope.alg == "X25519-HKDF-SHA256-AES256GCM") {
            "Unsupported blind relay envelope"
        }
        val privRaw = b64Dec.decode(recipientPrivBase64Url.trim())
        val epkRaw = b64Dec.decode(envelope.epk.trim())
        val kf = KeyFactory.getInstance("X25519")
        val privKey = kf.generatePrivate(PKCS8EncodedKeySpec(X25519_PKCS8_PREFIX + privRaw))
        val epkKey = kf.generatePublic(X509EncodedKeySpec(X25519_SPKI_PREFIX + epkRaw))

        val ka = KeyAgreement.getInstance("X25519")
        ka.init(privKey)
        ka.doPhase(epkKey, true)
        val shared = ka.generateSecret()

        val aesKey = hkdfSha256(
            ikm = shared,
            salt = epkRaw,
            info = "anyagent-blind-relay-v1:$channelId".toByteArray(Charsets.UTF_8),
        )
        val nonce = b64Dec.decode(envelope.nonce)
        val ctAndTag = b64Dec.decode(envelope.ciphertext) + b64Dec.decode(envelope.tag)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(aesKey, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD("anyagent-e2e-v1:$channelId".toByteArray(Charsets.UTF_8))
        return String(cipher.doFinal(ctAndTag), Charsets.UTF_8)
    }
}
