#if canImport(SwiftUI)
import SwiftUI

@MainActor
public final class CompanionStore: ObservableObject {
    @Published public var overview: ConsoleOverview?
    @Published public var lastError: String?
    @Published public var promptText: String = ""
    private let client: HubApiClient

    public init(baseURL: URL = URL(string: "http://127.0.0.1:3030")!, sessionCookie: String? = nil) {
        self.client = HubApiClient(baseURL: baseURL, sessionCookie: sessionCookie)
    }

    public func refresh() async {
        do {
            overview = try await client.fetchOverview()
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func approve(_ taskId: String, decision: String) async {
        do {
            try await client.decideApproval(taskId: taskId, decision: decision)
            await refresh()
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func submitPrompt() async {
        let trimmed = promptText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            try await client.launchTask(agent: "route", intent: trimmed)
            promptText = ""
            await refresh()
        } catch {
            lastError = error.localizedDescription
        }
    }
}

public struct CompanionPopoverView: View {
    @ObservedObject var store: CompanionStore

    public init(store: CompanionStore) {
        self.store = store
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("AnyAgent Cockpit")
                    .font(.headline)
                Spacer()
                Button("Refresh") { Task { await store.refresh() } }
            }

            if let err = store.lastError {
                Text(err).font(.caption).foregroundStyle(.red)
            }

            if let ov = store.overview {
                HStack(spacing: 8) {
                    Text("v\(ov.version)").font(.caption.monospaced())
                    Text(ov.paused ? "PAUSED" : "ACTIVE")
                        .font(.caption.bold())
                        .foregroundStyle(ov.paused ? .orange : .green)
                }

                Divider()
                Text("Fleet (\(ov.workers.filter(\.online).count)/\(ov.workers.count) online)")
                    .font(.subheadline.bold())
                ForEach(ov.workers) { w in
                    HStack {
                        Circle()
                            .fill(w.online ? Color.green : Color.gray)
                            .frame(width: 8, height: 8)
                        Text(w.alias).font(.callout)
                        Spacer()
                        Text("\(w.activeSlots)/\(w.maxConcurrency)").font(.caption.monospaced())
                    }
                }

                if !ov.pendingApprovals.isEmpty {
                    Divider()
                    Text("Pending Approvals (\(ov.pendingApprovals.count))")
                        .font(.subheadline.bold())
                    ForEach(ov.pendingApprovals) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(item.agent_name ?? "agent").font(.caption.bold())
                            Text(item.intent).font(.caption).lineLimit(2)
                            HStack {
                                Button("Approve") { Task { await store.approve(item.task_id, decision: "approve") } }
                                Button("Deny") { Task { await store.approve(item.task_id, decision: "deny") } }
                            }
                        }
                    }
                }
            } else {
                Text("Connect to Hub Console (:3030)").font(.caption).foregroundStyle(.secondary)
            }

            Divider()
            HStack {
                TextField("Route prompt to fleet…", text: $store.promptText)
                    .textFieldStyle(.roundedBorder)
                Button("Run") { Task { await store.submitPrompt() } }
            }
        }
        .padding(12)
        .frame(width: 320)
        .task { await store.refresh() }
    }
}
#endif
