object Greeter:
  def greet(name: String): String = s"Hello, $name!"

@main def hello(): Unit = println(Greeter.greet("sbt"))
