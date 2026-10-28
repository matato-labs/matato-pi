defmodule WebApp.Channels.NativeTest do
  use ExUnit.Case, async: false
  require Ecto.Query
  setup {Req.Test, :verify_on_exit!}
  alias WebApp.Channels.{Binding, Connection, Delivery, Native, Part, Worker}
  alias WebApp.Data.Repo

  setup do
    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :discord_native_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})
    :ok = WebApp.Settings.put_secret(%{"key" => "native.test", "value" => "nativePrivateToken"})

    connection =
      Repo.insert!(%Connection{
        provider: "discord",
        label: "Native",
        mode: "gateway",
        secret_ref: "native.test",
        bot_id: "nativeBot",
        credential_fingerprint: WebApp.Channels.Credentials.fingerprint("nativePrivateToken"),
        state: "connected",
        enabled: true,
        allowed_destination_ids: ["100"],
        allowed_sender_ids: ["200"],
        config: %{
          "native_actions" =>
            ~w(list_guilds server_info list_channels channel_info list_roles member_info search_members fetch_messages list_pins edit pin unpin delete_message create_thread add_role remove_role),
          "native_role_ids" => ["300"],
          "native_member_ids" => ["200"]
        }
      })

    binding =
      Repo.insert!(%Binding{
        connection_id: connection.id,
        channel_key: "100",
        guild_key: "400",
        scope_key: "200",
        session_id: "nativeSession"
      })

    on_exit(fn ->
      Worker.run(fn ->
        for delivery <- Repo.all(Delivery), delivery.connection_id == connection.id do
          Repo.delete_all(Ecto.Query.from(p in Part, where: p.delivery_id == ^delivery.id))
          Repo.delete!(delivery)
        end

        Repo.delete_all(Ecto.Query.from(b in Binding, where: b.connection_id == ^connection.id))
        Repo.delete!(connection)
      end)

      WebApp.Settings.delete_secret("native.test")
      Application.delete_env(:web_app, :channels_runtime)
      Application.delete_env(:web_app, :discord_native_req_options)
      Application.delete_env(:web_app, :discord_req_options)
    end)

    %{
      connection: connection,
      binding: binding,
      context: %{session_id: "nativeSession", agent_id: nil, generation: "runtime-generation"}
    }
  end

  test "guild inventory uses only the bound guild route and whitelists response fields", c do
    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "GET"
      assert conn.request_path == "/api/v10/guilds/400"
      assert Plug.Conn.get_req_header(conn, "authorization") == ["Bot nativePrivateToken"]
      Req.Test.json(conn, %{id: "400", name: "Bound", secret: "nativePrivateToken"})
    end)

    assert {:ok, %{data: [%{"id" => "400", "name" => "Bound"}]}} =
             Native.perform(c.context, %{"action" => "list_guilds"})
  end

  test "channel inventory cannot reveal other guild channels; messages are bounded", c do
    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/channels/100"

      Req.Test.json(conn, %{
        id: "100",
        guild_id: "400",
        name: "Bound",
        permission_overwrites: [%{private: true}]
      })
    end)

    assert {:ok, %{data: [%{"id" => "100"} = channel]}} =
             Native.perform(c.context, %{"action" => "list_channels"})

    refute Map.has_key?(channel, "permission_overwrites")

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/channels/100/messages"
      assert URI.decode_query(conn.query_string) == %{"limit" => "2", "before" => "999"}

      Req.Test.json(conn, [
        %{
          id: "1",
          channel_id: "100",
          content: "hello",
          author: %{id: "200", email: "private"},
          webhook_token: "private"
        }
      ])
    end)

    assert {:ok, %{data: [%{"author" => %{"id" => "200"}} = message]}} =
             Native.perform(c.context, %{
               "action" => "fetch_messages",
               "limit" => 2,
               "before" => "999"
             })

    refute Map.has_key?(message, "webhook_token")
  end

  test "remaining reads use only exact bound routes", c do
    for {params, route, body} <- [
          {%{"action" => "server_info"}, "/api/v10/guilds/400", %{id: "400", name: "Bound"}},
          {%{"action" => "channel_info"}, "/api/v10/channels/100",
           %{id: "100", guild_id: "400", name: "Bound"}},
          {%{"action" => "list_roles"}, "/api/v10/guilds/400/roles",
           [%{id: "300", name: "Member"}]},
          {%{"action" => "member_info", "member_id" => "200"}, "/api/v10/guilds/400/members/200",
           %{user: %{id: "200", username: "Member"}}},
          {%{"action" => "list_pins"}, "/api/v10/channels/100/pins", []}
        ] do
      Req.Test.expect(__MODULE__, fn conn ->
        assert conn.method == "GET"
        assert conn.request_path == route
        Req.Test.json(conn, body)
      end)

      assert {:ok, %{data: _data}} = Native.perform(c.context, params)
    end
  end

  test "provider mismatches and malformed receipts do not expose unrelated objects", c do
    for {action, body} <- [
          {%{"action" => "list_guilds"}, %{id: "666", name: "Other"}},
          {%{"action" => "channel_info"}, %{id: "100", guild_id: "666"}},
          {%{"action" => "member_info", "member_id" => "200"}, %{user: %{id: "666"}}},
          {%{"action" => "fetch_messages"}, [%{id: "500", channel_id: "666", content: "secret"}]},
          {%{"action" => "list_roles"}, ["invalid"]}
        ] do
      Req.Test.expect(__MODULE__, &Req.Test.json(&1, body))
      assert {:error, :invalid_provider_receipt} = Native.perform(c.context, action)
    end
  end

  test "explicit destinations, unsupported actions, member and role escalation fail before HTTP",
       c do
    for params <- [
          %{"action" => "server_info", "guild_id" => "666"},
          %{"action" => "channel_info", "channel_id" => "666"},
          %{"action" => "upload", "path" => "/etc/passwd"},
          %{"action" => "member_info", "member_id" => "666"},
          %{
            "action" => "add_role",
            "role_id" => "666",
            "member_id" => "200",
            "request_key" => "x"
          },
          %{
            "action" => "add_role",
            "role_id" => "300",
            "member_id" => "666",
            "request_key" => "x"
          },
          %{"action" => "fetch_messages", "limit" => 1000}
        ] do
      assert {:error, _} = Native.perform(c.context, params)
    end

    assert {:error, :forbidden_or_stale} =
             Native.perform(%{c.context | generation: "stale"}, %{"action" => "list_guilds"})
  end

  test "bound native actions do not recheck sender or destination allowlists", c do
    connection =
      Repo.update!(
        Ecto.Changeset.change(c.connection, allowed_sender_ids: [], allowed_destination_ids: [])
      )

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/guilds/400"
      Req.Test.json(conn, %{id: "400", name: "Bound"})
    end)

    assert {:ok, %{data: [%{"id" => "400"}]}} =
             Native.perform(c.context, %{"action" => "list_guilds"})

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "PATCH"
      assert conn.request_path == "/api/v10/channels/100/messages/500"
      Req.Test.json(conn, %{id: "500"})
    end)

    assert {:ok, %{message_key: "500"}} =
             Native.send(connection, c.binding, "edit", %{
               external_message_key: "500",
               text: "Updated"
             })
  end

  test "DM capabilities exclude guild actions while retaining bound channel reads", c do
    binding = Repo.update!(Ecto.Changeset.change(c.binding, guild_key: ""))
    refute "server_info" in Native.capabilities(c.connection, binding)
    assert "fetch_messages" in Native.capabilities(c.connection, binding)

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/channels/100"
      Req.Test.json(conn, %{id: "100", type: 1, recipients: [%{id: "private"}]})
    end)

    assert {:ok, %{data: %{"id" => "100"} = channel}} =
             Native.perform(c.context, %{"action" => "channel_info"})

    refute Map.has_key?(channel, "recipients")

    assert {:error, :unsupported_action} =
             Native.perform(c.context, %{"action" => "server_info"})
  end

  test "edit dispatch rechecks the configured native policy", c do
    denied = %{c.connection | config: %{}}
    payload = %{external_message_key: "500", text: "Updated"}

    assert {:error, {:rejected, :unsupported_action}} =
             Native.send(denied, c.binding, "edit", payload)

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "PATCH"
      assert conn.request_path == "/api/v10/channels/100/messages/500"
      Req.Test.json(conn, %{id: "500"})
    end)

    assert {:ok, %{message_key: "500"}} = Native.send(c.connection, c.binding, "edit", payload)
  end

  test "removed react action grants no capability or effect even in legacy config", c do
    connection = %{c.connection | config: %{"native_actions" => ["react"]}}
    payload = %{external_message_key: "500", emoji: "✅"}
    assert Native.capabilities(connection) == []

    assert {:error, {:rejected, :unsupported_action}} =
             Native.send(connection, c.binding, "react", payload)

    assert {:error, :unsupported_action} =
             Native.perform(c.context, %{
               "action" => "react",
               "external_message_key" => "500",
               "emoji" => "✅",
               "request_key" => "removed"
             })

    assert Repo.aggregate(Delivery, :count) == 0
  end

  test "role administration defaults off even when action allowlist includes roles", c do
    connection = %{
      c.connection
      | config: %{"native_actions" => ~w(add_role remove_role pin upload)}
    }

    assert Native.capabilities(connection) == ["pin"]
    assert Native.capabilities(%{connection | provider: "telegram"}) == []
  end

  test "member search returns only permitted senders with public identity fields", c do
    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/guilds/400/members/search"
      assert URI.decode_query(conn.query_string) == %{"query" => "a", "limit" => "20"}

      Req.Test.json(conn, [
        %{user: %{id: "200", username: "a", email: "secret"}},
        %{user: %{id: "666", username: "another"}}
      ])
    end)

    assert {:ok, %{data: [%{"user" => %{"id" => "200", "username" => "a"}}]}} =
             Native.perform(c.context, %{"action" => "search_members", "query" => "a"})
  end

  test "native reads reject oversized provider responses before exposing content", c do
    Req.Test.expect(__MODULE__, fn conn ->
      Req.Test.json(conn, %{id: "400", name: String.duplicate("x", 2_000_001)})
    end)

    assert {:error, :provider_read_failed} =
             Native.perform(c.context, %{"action" => "server_info"})
  end

  test "read errors are redacted and neither 503 nor redirects are retried", c do
    for status <- [503, 302, 403] do
      Req.Test.expect(__MODULE__, fn conn ->
        conn
        |> Plug.Conn.put_resp_header("location", "https://evil.invalid/nativePrivateToken")
        |> Plug.Conn.send_resp(status, "nativePrivateToken")
      end)

      assert {:error, reason} = Native.perform(c.context, %{"action" => "server_info"})
      refute inspect(reason) =~ "nativePrivateToken"
    end
  end

  test "extended mutation adapter uses exact routes and real receipts", c do
    for {operation, method, route, payload} <- [
          {"pin", "PUT", "/api/v10/channels/100/pins/500", %{external_message_key: "500"}},
          {"unpin", "DELETE", "/api/v10/channels/100/pins/500", %{external_message_key: "500"}},
          {"delete_message", "DELETE", "/api/v10/channels/100/messages/500",
           %{external_message_key: "500"}},
          {"add_role", "PUT", "/api/v10/guilds/400/members/200/roles/300",
           %{member_id: "200", role_id: "300"}},
          {"remove_role", "DELETE", "/api/v10/guilds/400/members/200/roles/300",
           %{member_id: "200", role_id: "300"}}
        ] do
      Req.Test.expect(__MODULE__, fn conn ->
        assert conn.method == method
        assert conn.request_path == route
        Plug.Conn.send_resp(conn, 204, "")
      end)

      assert {:ok, %{message_key: _}} = Native.send(c.connection, c.binding, operation, payload)
    end

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/channels/100/messages/500/threads"
      assert conn.method == "POST"
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert Jason.decode!(body) == %{"name" => "Topic", "auto_archive_duration" => 1440}
      Req.Test.json(conn, %{id: "600"})
    end)

    assert {:ok, %{message_key: "600"}} =
             Native.send(c.connection, c.binding, "create_thread", %{
               external_message_key: "500",
               name: "Topic"
             })
  end

  test "invalid receipts and provider failures never claim mutation success or retry", c do
    for {status, body, expected} <- [
          {200, %{}, :uncertain},
          {503, %{token: "nativePrivateToken"}, :uncertain},
          {403, %{}, :rejected},
          {429, %{retry_after: 1.5}, :rate_limited}
        ] do
      Req.Test.expect(__MODULE__, fn conn ->
        conn |> Plug.Conn.put_status(status) |> Req.Test.json(body)
      end)

      assert {:error, {^expected, reason}} =
               Native.send(c.connection, c.binding, "pin", %{external_message_key: "500"})

      refute inspect(reason) =~ "nativePrivateToken"
    end

    assert {:error, {:rejected, _}} = Native.send(c.connection, c.binding, "ban", %{})

    assert {:error, {:rejected, _}} =
             Native.send(c.connection, c.binding, "add_role", %{member_id: "666", role_id: "300"})
  end

  test "edit admission is durable and deduplicated by the session tool-call key", c do
    params = %{
      "action" => "edit",
      "external_message_key" => "500",
      "text" => "new",
      "request_key" => "call1"
    }

    assert {:ok, %{id: id}} = Native.perform(c.context, params)
    assert {:ok, %{id: ^id}} = Native.perform(c.context, params)

    assert %{operation: "edit", source_key: "native:nativeSession:call1"} =
             Repo.get!(Delivery, id)

    assert {:error, :request_key_required} =
             Native.perform(c.context, Map.delete(params, "request_key"))
  end
end
