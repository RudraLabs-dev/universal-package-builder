defmodule HelloExTest do
  use ExUnit.Case
  doctest HelloEx

  test "greets by name", do: assert(HelloEx.greet("ci") == "Hello, ci!")
end
