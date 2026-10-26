defmodule WebApp.PiPackageTest do
  use ExUnit.Case, async: false

  alias WebApp.PiPackage

  test "package resources use the checkout independently of automation skill lookup config" do
    old_config = Application.fetch_env!(:web_app, :pi_package_root)
    on_exit(fn -> Application.put_env(:web_app, :pi_package_root, old_config) end)
    Application.put_env(:web_app, :pi_package_root, "/unused")

    assert PiPackage.args() == ["--extension", Path.expand("pi-package")]
  end

  test "session context preserves bridge credentials and secret stripping for profile sessions" do
    context = %{session_id: "conversation"}
    environment = Map.new(PiPackage.env(%{id: 42}, context))

    assert environment[~c"PI_BOT_AGENT_ID"] == ~c"42"
    assert environment[~c"PI_BOT_SESSION_ID"] == ~c"conversation"

    assert %{execution_identity: 42, session_id: "conversation", scopes: scopes} =
             environment[~c"PI_BOT_BRIDGE_TOKEN"] |> List.to_string() |> WebApp.Bridge.scope()

    assert "bot_messages:read" in scopes
    assert "bot_messages:write" in scopes

    for {name, false} <- PiPackage.env_vars_to_unset_in_child() do
      assert Map.fetch!(environment, name) == false
    end

    general = Map.new(PiPackage.env(nil, context))
    assert general[~c"PI_BOT_SESSION_ID"] == ~c"conversation"
    assert general[~c"PI_BOT_AGENT_ID"] == false

    assert %{session_id: "conversation", execution_identity: nil, scopes: scopes} =
             general[~c"PI_BOT_BRIDGE_TOKEN"] |> List.to_string() |> WebApp.Bridge.scope()

    assert "channels:status" in scopes
    assert "channels:action" in scopes
    refute "bot_messages:write" in scopes

    for environment <- [PiPackage.env(), PiPackage.env(%{id: 42})] do
      environment = Map.new(environment)
      assert environment[~c"PI_BOT_SESSION_ID"] == false

      assert %{session_id: nil, scopes: scopes} =
               environment[~c"PI_BOT_BRIDGE_TOKEN"] |> List.to_string() |> WebApp.Bridge.scope()

      refute "bot_messages:read" in scopes
      refute "bot_messages:write" in scopes
      refute "channels:action" in scopes
      refute "channels:status" in scopes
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
