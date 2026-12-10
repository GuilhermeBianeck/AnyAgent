import AnyAgentCompanionKit
import Foundation

func check(_ cond: Bool, _ msg: String) {
    if !cond {
        fputs("FAIL: \(msg)\n", stderr)
        exit(1)
    }
}

do {
    // 1. Native Swift CryptoKit encrypt/decrypt round-trip + tamper defense
    let kp = BlindRelayCrypto.generateKeyPair()
    let channelId = try BlindRelayCrypto.deriveChannelId(recipientPublicKeyBase64Url: kp.publicKeyBase64Url)
    check(channelId.count == 32, "channelId must be 32 hex chars")

    let payload = Data(#"{"kind":"approval_pending","taskId":"t_swift_1","agent":"codex","intent":"run tests"}"#.utf8)
    let env = try BlindRelayCrypto.encrypt(
        plaintext: payload,
        recipientPublicKeyBase64Url: kp.publicKeyBase64Url,
        channelId: channelId
    )
    let roundtrip = try BlindRelayCrypto.decrypt(
        envelope: env,
        recipientPrivateKeyBase64Url: kp.privateKeyBase64Url,
        channelId: channelId
    )
    check(roundtrip == payload, "Swift CryptoKit round-trip mismatch")

    var aadFailed = false
    do {
        _ = try BlindRelayCrypto.decrypt(
            envelope: env,
            recipientPrivateKeyBase64Url: kp.privateKeyBase64Url,
            channelId: "00000000000000000000000000000000"
        )
    } catch {
        aadFailed = true
    }
    check(aadFailed, "AAD channelId mismatch must fail decryption")

    // 2. Real cross-language vector: Node 22 Hub (`blind-relay.ts`) -> Apple CryptoKit!
    let nodePub = "rMBAK2fauu8GhD8xywTT4s5ho7b8nM7K0Lx3kOio0nQ"
    let nodePriv = "yEvRF4S7YeKMwW4hqPkqs4WIFW-csk_dO0h3b8j2LWA"
    let expectedChannel = "542445805706eb647c4150f1c997a34e"
    let derivedChannel = try BlindRelayCrypto.deriveChannelId(recipientPublicKeyBase64Url: nodePub)
    check(derivedChannel == expectedChannel, "Node/Swift channelId derivation mismatch")

    let nodeEnvelope = BlindRelayEnvelope(
        v: 1,
        alg: "X25519-HKDF-SHA256-AES256GCM",
        epk: "QR-1hTAccSrOlBgMwIPA0xoPGdULtXRv63TMS-tqu3k",
        nonce: "ojWOIf8TfOKELAzJ",
        ciphertext: "RipZEzcAR4Y1_upebvARIVKafAGpYgUKWt2fvgAtdRvam04oc8h5OPw5opAe1cNPzkVRqJd0cYHKkhwAbEMY6WrdTjEwgC8ONNeMbE_w9-FC2lwYCvbUL25C2DVSeaftnYoCvOM",
        tag: "KA1EE4hmEzJEE_f3HS3rFg"
    )
    let decrypted = try BlindRelayCrypto.decrypt(
        envelope: nodeEnvelope,
        recipientPrivateKeyBase64Url: nodePriv,
        channelId: derivedChannel
    )
    let decoded = try JSONDecoder().decode(WakeupPayload.self, from: decrypted)
    check(decoded.kind == "approval_pending", "decoded.kind mismatch")
    check(decoded.taskId == "task_cross_lang_1", "decoded.taskId mismatch")
    check(decoded.agent == "claude", "decoded.agent mismatch")
    check(decoded.intent == "Deploy v5 safely", "decoded.intent mismatch")

    print("PASS: Swift CryptoKit round-trip + tamper defense + live Node 22 -> Apple CryptoKit E2E vector verified!")
} catch {
    fputs("FAIL: Unexpected error: \(error)\n", stderr)
    exit(1)
}
