defmodule WebAppWeb.ChannelControllerTest do
  use WebAppWeb.ConnCase, async: false

  alias WebApp.{Bridge, Channels}
  alias WebApp.Data.Repo

  setup do
    session = "channelApi#{System.unique_integer([:positive])}"
    generation = Ecto.UUID.generate()
    parent = self()

    start_supervised!(
      {Task,
       fn ->
         {:ok, _} = Registry.register(WebApp.Sessions.ProcessRegistry, session, nil)
         send(parent, :context_ready)
         context_loop(%{agent_id: nil, generation: generation, status: :working})
       end}
    )

    assert_receive :context_ready
    %{session: session, token: Bridge.issue(nil, session)}
  end

  defp context_loop(context) do
    receive do
      {:"$gen_call", from, :peer_context} ->
        GenServer.reply(from, {:ok, context})
        context_loop(context)
    end
  end

  test "only session credentials authorize internal tools; obsolete API stays absent", c do
    assert c.conn |> get("/api/internal/channel-status") |> json_response(401)
    token = Bridge.issue(nil)

    assert c.conn
           |> put_req_header("authorization", "Bearer #{token}")
           |> get("/api/internal/channel-status")
           |> json_response(403)

    assert get(c.conn, "/api/channels").status == 404
    assert post(c.conn, "/api/channels", %{}).status == 404
  end

  test "general sessions remain session-scoped and unbound sessions have no authority", c do
    assert %{"error" => "unbound_session"} =
             request(c) |> get("/api/internal/channel-status") |> json_response(422)

    assert %{"error" => "forbidden_or_stale"} =
             request(c)
             |> post("/api/internal/channel-actions", %{action: "send", text: "hello"})
             |> json_response(422)

    assert request(c)
           |> put_req_header("x-pi-bot-session", "somebodyElse")
           |> get("/api/internal/channel-status")
           |> json_response(403)
  end

  test "status returns only binding capabilities, not provider routes or secrets", c do
    {:ok, connection} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => c.session,
        "secret_ref" => "private.token",
        "mode" => "polling",
        "enabled" => true,
        "allowed_sender_ids" => ["privateActor"],
        "allowed_destination_ids" => ["privateDestination"]
      })

    :ok = WebApp.Settings.put_secret(%{key: "private.token", value: "channelApiToken"})

    Repo.query!(
      "UPDATE channel_connections SET state = 'connected', credential_fingerprint = ?, bot_id = ? WHERE id = ?",
      [
        WebApp.Channels.Credentials.fingerprint("channelApiToken"),
        "fixture#{connection.id}",
        connection.id
      ]
    )

    Repo.query!(
      "INSERT INTO channel_bindings (connection_id, channel_key, guild_key, thread_key, scope_key, session_id, state, epoch, inserted_at, updated_at) VALUES (?, ?, '', '', ?, ?, 'active', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [connection.id, "privateDestination", "privateActor", c.session]
    )

    on_exit(fn ->
      Repo.query!("DELETE FROM channel_deliveries WHERE connection_id = ?", [connection.id])
      Repo.query!("DELETE FROM channel_bindings WHERE connection_id = ?", [connection.id])
      Repo.query!("DELETE FROM channel_connections WHERE id = ?", [connection.id])
      WebApp.Settings.delete_secret("private.token")
    end)

    response = request(c) |> get("/api/internal/channel-status") |> json_response(200)
    assert response["actions"] == ["status", "send"]
    assert Enum.sort(Map.keys(response)) == ["actions", "binding_id", "epoch", "state"]

    Repo.query!(
      "INSERT INTO channel_deliveries (connection_id, binding_id, source_key, purpose, connection_epoch, binding_epoch, destination, state, inserted_at, updated_at) VALUES (?, ?, 'apiReceipt', 'action', 1, 1, '{\"channel_key\":\"privateDestination\"}', 'completed', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [connection.id, response["binding_id"]]
    )

    [[id]] = Repo.query!("SELECT id FROM channel_deliveries WHERE source_key = 'apiReceipt'").rows

    assert %{"id" => ^id, "state" => "completed", "binding_id" => _} =
             request(c) |> get("/api/internal/channel-status?id=#{id}") |> json_response(200)

    assert request(c) |> get("/api/internal/channel-status?id=invalid") |> json_response(422)
    assert request(c) |> get("/api/internal/channel-status?id[]=1") |> json_response(422)

    Repo.query!(
      "INSERT INTO channel_bindings (connection_id, channel_key, guild_key, thread_key, scope_key, session_id, state, epoch, inserted_at, updated_at) VALUES (?, 'foreign', '', '', 'foreign', 'foreignSession', 'active', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [connection.id]
    )

    [[foreign]] =
      Repo.query!("SELECT id FROM channel_bindings WHERE session_id = 'foreignSession'").rows

    Repo.query!("UPDATE channel_deliveries SET binding_id = ? WHERE id = ?", [foreign, id])
    assert request(c) |> get("/api/internal/channel-status?id=#{id}") |> json_response(422)
  end

  test "native actions reject unsupported actions, destinations, paths and malformed payloads",
       c do
    for action <- [
          %{action: "send", text: "hello", destination: "elsewhere"},
          %{action: "send"},
          %{action: "send", text: 42},
          %{action: "voice_join"},
          %{action: "voice_listen"},
          %{action: "voice_speak", text: "hello"},
          %{action: "voice_interrupt"},
          %{action: "voice_leave"},
          %{action: "upload", path: "/etc/passwd"},
          %{action: "react", external_message_key: "500", emoji: "✅"},
          %{action: "delete", external_message_key: "123"},
          %{action: "list_guilds", guild_id: "666"},
          %{action: "fetch_messages", channel_id: "666"},
          %{action: "fetch_messages", limit: 51},
          %{action: "add_role", member_id: "200", role_id: "300", permissions: "administrator"},
          %{action: "pin", external_message_key: "500", request_key: String.duplicate("x", 201)}
        ] do
      assert %{"error" => "unsupported_action_or_options"} =
               request(c) |> post("/api/internal/channel-actions", action) |> json_response(422)
    end
  end

  test "finite native actions pass transport validation but unbound sessions gain no authority",
       c do
    for action <- [
          %{action: "server_info"},
          %{action: "fetch_messages", limit: 2, before: "500"},
          %{action: "add_role", member_id: "200", role_id: "300", request_key: "hostCall"}
        ] do
      response = request(c) |> post("/api/internal/channel-actions", action) |> json_response(422)
      refute response["error"] == "unsupported_action_or_options"
      refute inspect(response) =~ "private"
    end
  end

  defp request(c),
    do:
      c.conn
      |> put_req_header("authorization", "Bearer #{c.token}")
      |> put_req_header("x-pi-bot-session", c.session)
end
