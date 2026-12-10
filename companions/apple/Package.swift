// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "AnyAgentCompanion",
    platforms: [
        .macOS(.v14),
        .iOS(.v17),
    ],
    products: [
        .library(name: "AnyAgentCompanionKit", targets: ["AnyAgentCompanionKit"]),
        .executable(name: "AnyAgentMenuBarApp", targets: ["AnyAgentMenuBarApp"]),
        .executable(name: "AnyAgentCompanionVerify", targets: ["AnyAgentCompanionVerify"]),
    ],
    targets: [
        .target(
            name: "AnyAgentCompanionKit",
            path: "Sources/AnyAgentCompanionKit"
        ),
        .executableTarget(
            name: "AnyAgentMenuBarApp",
            dependencies: ["AnyAgentCompanionKit"],
            path: "Sources/AnyAgentMenuBarApp"
        ),
        .executableTarget(
            name: "AnyAgentCompanionVerify",
            dependencies: ["AnyAgentCompanionKit"],
            path: "Sources/AnyAgentCompanionVerify"
        ),
        .testTarget(
            name: "AnyAgentCompanionKitTests",
            dependencies: ["AnyAgentCompanionKit"],
            path: "Tests/AnyAgentCompanionKitTests"
        ),
    ]
)
