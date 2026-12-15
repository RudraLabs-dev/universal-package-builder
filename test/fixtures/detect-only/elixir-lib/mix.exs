defmodule Hello.MixProject do
  use Mix.Project
  def project, do: [app: :hello_ex, version: "0.1.0", package: package()]
  defp package, do: [licenses: ["MIT"]]
end
