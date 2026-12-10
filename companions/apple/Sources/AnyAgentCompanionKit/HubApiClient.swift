import Foundation

public struct WorkerSummary: Codable, Sendable, Identifiable {
    public var id: String { nodeId }
    public let nodeId: String
    public let alias: String
    public let online: Bool
    public let activeSlots: Int
    public let maxConcurrency: Int
}

public struct PendingApprovalSummary: Codable, Sendable, Identifiable {
    public var id: String { task_id }
    public let task_id: String
    public let agent_name: String?
    public let intent: String
    public let surface: String?
}

public struct ConsoleOverview: Codable, Sendable {
    public let version: String
    public let paused: Bool
    public let approvalMode: String
    public let workers: [WorkerSummary]
    public let pendingApprovals: [PendingApprovalSummary]
}

/// Async Swift client for the AnyAgent Operator Console REST API (Phase 4/5).
public actor HubApiClient {
    public let baseURL: URL
    private var sessionCookie: String?
    private let session: URLSession

    public init(baseURL: URL, sessionCookie: String? = nil, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.sessionCookie = sessionCookie
        self.session = session
    }

    public func setSessionCookie(_ cookie: String?) {
        self.sessionCookie = cookie
    }

    public func fetchOverview() async throws -> ConsoleOverview {
        var req = URLRequest(url: baseURL.appendingPathComponent("api/overview"))
        if let cookie = sessionCookie { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.userAuthenticationRequired)
        }
        return try JSONDecoder().decode(ConsoleOverview.self, from: data)
    }

    public func decideApproval(taskId: String, decision: String) async throws {
        var req = URLRequest(url: baseURL.appendingPathComponent("api/approvals/\(taskId)/\(decision)"))
        req.httpMethod = "POST"
        req.setValue("1", forHTTPHeaderField: "X-AnyAgent-CSRF")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let cookie = sessionCookie { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        req.httpBody = Data("{}".utf8)
        let (_, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
    }

    public func launchTask(agent: String = "route", intent: String) async throws {
        var req = URLRequest(url: baseURL.appendingPathComponent("api/tasks"))
        req.httpMethod = "POST"
        req.setValue("1", forHTTPHeaderField: "X-AnyAgent-CSRF")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let cookie = sessionCookie { req.setValue(cookie, forHTTPHeaderField: "Cookie") }
        req.httpBody = try JSONSerialization.data(withJSONObject: ["agent": agent, "intent": intent])
        let (_, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
    }
}
