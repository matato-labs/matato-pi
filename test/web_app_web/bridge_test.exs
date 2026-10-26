defmodule WebAppWeb.BridgeTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  alias WebApp.Bridge

  test "bridge credentials authorize only automation endpoints and revoke with the execution", %{
    conn: conn
  } do
    token = Bridge.issue(%{id: 42})

    assert %{execution_identity: 42, scopes: ["automations:read", "automations:write"]} =
             Bridge.scope(token)

    authenticated = put_req_header(conn, "authorization", "Bearer #{token}")
    assert %{"automations" => _} = authenticated |> get("/api/automations") |> json_response(200)

    assert %{"error" => "insufficient_scope"} =
             authenticated |> post("/api/sessions", %{}) |> json_response(403)

    assert {:error, {:redirect, %{to: "/login"}}} = live(authenticated, "/settings")

    :ok = Bridge.revoke()
    assert nil == Bridge.scope(token)

    assert %{"error" => "unauthorized"} =
             authenticated |> get("/api/automations") |> json_response(401)
  end

  test "an execution dying without explicit revocation invalidates only its own credential", %{
    conn: conn
  } do
    parent = self()
    surviving = Bridge.issue(nil)

    owner =
      start_supervised!(
        {Task,
         fn ->
           send(parent, {:issued, Bridge.issue(%{id: 42}, "conversation")})

           receive do
             :stop -> :ok
           end
         end}
      )

    assert_receive {:issued, token}
    assert %{session_id: "conversation", scopes: scopes} = Bridge.scope(token)
    assert "bot_messages:read" in scopes
    assert "bot_messages:write" in scopes
    monitor = Process.monitor(owner)
    send(owner, :stop)
    assert_receive {:DOWN, ^monitor, :process, ^owner, :normal}
    refute Bridge.scope(token)
    assert Bridge.scope(surviving)

    assert conn
           |> put_req_header("authorization", "Bearer #{token}")
           |> get("/api/automations")
           |> json_response(401)

    assert conn
           |> put_req_header("authorization", "Bearer #{surviving}")
           |> get("/api/automations")
           |> json_response(200)

    Bridge.revoke()
  end

  test "Pi receives only bridge context, never the deployment encryption inputs" do
    env = WebApp.PiPackage.env(%{id: 7}) |> Map.new()

    assert %{execution_identity: 7} =
             env[~c"PI_BOT_BRIDGE_TOKEN"] |> List.to_string() |> Bridge.scope()

    assert env[~c"PI_BOT_AGENT_ID"] == ~c"7"

    assert env[~c"PI_BOT_SECRETS_KEY"] == false
    assert env[~c"PI_BOT_SECRETS_KEY_FILE"] == false
    assert env[~c"SECRET_KEY_BASE"] == false
    WebApp.PiPackage.revoke()
    assert nil == env[~c"PI_BOT_BRIDGE_TOKEN"] |> List.to_string() |> Bridge.scope()
  end
end
