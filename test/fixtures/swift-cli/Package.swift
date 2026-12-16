// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "HelloSwift",
    products: [
        .executable(name: "hello-swift", targets: ["hello-swift"]),
    ],
    targets: [
        .target(name: "HelloCore"),
        .executableTarget(name: "hello-swift", dependencies: ["HelloCore"]),
        .testTarget(name: "HelloCoreTests", dependencies: ["HelloCore"]),
    ]
)
