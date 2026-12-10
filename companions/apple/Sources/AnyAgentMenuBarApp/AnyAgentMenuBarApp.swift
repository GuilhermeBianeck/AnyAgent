#if os(macOS)
import AnyAgentCompanionKit
import SwiftUI

@main
struct AnyAgentMenuBarApp: App {
    @StateObject private var store = CompanionStore(
        baseURL: URL(string: ProcessInfo.processInfo.environment["ANYAGENT_CONSOLE_URL"] ?? "http://127.0.0.1:3030")!,
        sessionCookie: ProcessInfo.processInfo.environment["ANYAGENT_CONSOLE_COOKIE"]
    )

    var body: some Scene {
        MenuBarExtra("AnyAgent", systemImage: "cpu") {
            CompanionPopoverView(store: store)
        }
        .menuBarExtraStyle(.window)
    }
}
#else
import Foundation
@main struct Stub { static func main() {} }
#endif
