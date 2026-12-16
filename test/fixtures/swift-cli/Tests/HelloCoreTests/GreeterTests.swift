import XCTest
@testable import HelloCore

final class GreeterTests: XCTestCase {
    func testGreetsByName() {
        XCTAssertEqual(greet("ci"), "Hello, ci!")
    }
}
