defmodule WebApp.PiPackageTest do
  use ExUnit.Case, async: false

  alias WebApp.PiPackage

  test "package resources use the checkout independently of automation skill lookup config" do
    old_config = Application.fetch_env!(:web_app, :pi_package_root)
    on_exit(fn -> Application.put_env(:web_app, :pi_package_root, old_config) end)
    Application.put_env(:web_app, :pi_package_root, "/unused")

    assert PiPackage.args() == [
             "--extension",
             Path.expand("pi-package/extensions/automations.ts"),
             "--skill",
             Path.expand("pi-package/skills")
           ]
  end

  test "child context carries a profile ID only when associated and resources exist" do
    assert Map.new(PiPackage.env())[~c"PI_BOT_AGENT_ID"] == false
    assert Map.new(PiPackage.env(%{id: 42}))[~c"PI_BOT_AGENT_ID"] == ~c"42"

    assert Enum.all?(PiPackage.args() |> Enum.chunk_every(2), fn [_flag, path] ->
             File.exists?(path)
           end)
  end
end
