// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "S2Parity",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "S2Parity", path: "Sources/S2Parity")
    ]
)
