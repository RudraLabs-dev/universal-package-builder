defmodule HelloEx.MixProject do
  use Mix.Project

  def project do
    [
      app: :hello_ex,
      version: "0.3.0",
      elixir: "~> 1.14",
      description: "Fixture for the Universal Package Builder CI.",
      package: package(),
      releases: [hello_ex: []],
      deps: []
    ]
  end

  def application, do: [extra_applications: [:logger]]

  defp package do
    [
      licenses: ["MIT"],
      links: %{"GitHub" => "https://github.com/RudraLabs-dev/universal-package-builder"}
    ]
  end
end
