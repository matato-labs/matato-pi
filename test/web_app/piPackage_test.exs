defmodule WebApp.PiPackageTest do
  use ExUnit.Case, async: false

  alias WebApp.PiPackage

  test "package resources use the checkout independently of automation skill lookup config" do
    old_config = Application.fetch_env!(:web_app, :pi_package_root)
    on_exit(fn -> Application.put_env(:web_app, :pi_package_root, old_config) end)
    Application.put_env(:web_app, :pi_package_root, "/unused")

    assert PiPackage.args() == ["--extension", Path.expand("pi-package")]
  end

  test "peer context uses the listener port and is cleared for non-profile executions" do
    previous = Application.fetch_env!(:web_app, :peer_api_url)
    on_exit(fn -> Application.put_env(:web_app, :peer_api_url, previous) end)
    Application.put_env(:web_app, :peer_api_url, "http://127.0.0.1:4321")
    context = %{session_id: "conversation", token: "privateCapability"}
    environment = PiPackage.env(%{id: 42}, context) |> Map.new()

    assert environment[~c"PI_BOT_URL"] == ~c"http://127.0.0.1:4321"
    assert environment[~c"PI_BOT_SESSION_ID"] == ~c"conversation"
    assert environment[~c"PI_BOT_TOKEN"] == ~c"privateCapability"

    for environment <- [PiPackage.env(), PiPackage.env(nil, context), PiPackage.env(%{id: 42})],
        key <- ~w(PI_BOT_URL PI_BOT_SESSION_ID PI_BOT_TOKEN) do
      assert Map.new(environment)[to_charlist(key)] == false
    end
  end

  test "child context carries a profile ID only when associated and resources exist" do
    assert Map.new(PiPackage.env())[~c"PI_BOT_AGENT_ID"] == false
    assert Map.new(PiPackage.env(%{id: 42}))[~c"PI_BOT_AGENT_ID"] == ~c"42"

    assert Enum.all?(PiPackage.args() |> Enum.chunk_every(2), fn [_flag, path] ->
             File.exists?(path)
           end)
  end
end
