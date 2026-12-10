# AnyAgent Apple Companion (macOS Menu Bar + iOS SwiftUI)

Thin native Swift 6 / SwiftUI companion built on Apple `CryptoKit` (`Curve25519` + `HKDF<SHA256>` + `AES.GCM`) with byte-for-byte `anyagent-e2e-v1` blind relay interoperability.

## Build & Test

```bash
swift build
swift test
ANYAGENT_CONSOLE_URL=http://127.0.0.1:3030 swift run AnyAgentMenuBarApp
```
