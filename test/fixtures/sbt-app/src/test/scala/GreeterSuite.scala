class GreeterSuite extends munit.FunSuite:
  test("greets by name") {
    assertEquals(Greeter.greet("ci"), "Hello, ci!")
  }
