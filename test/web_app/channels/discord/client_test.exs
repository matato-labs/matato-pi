defmodule WebApp.Channels.Discord.ClientTest do
  use WebApp.Channels.ProviderCase
  alias WebApp.Channels.Discord.Client

  setup do
    previous = Application.get_env(:web_app, :discord_req_options)
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})

    on_exit(fn ->
      if previous,
        do: Application.put_env(:web_app, :discord_req_options, previous),
        else: Application.delete_env(:web_app, :discord_req_options)
    end)

    :ok
  end

  test "send targets the snapshotted thread and disables mentions", %{connection: connection} do
    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "POST"
      assert conn.request_path == "/api/v10/channels/222/messages"
      assert Plug.Conn.get_req_header(conn, "authorization") == ["Bot fake-provider-token"]
      {:ok, body, conn} = Plug.Conn.read_body(conn)

      assert %{"content" => "@everyone hello", "allowed_mentions" => %{"parse" => []}} =
               Jason.decode!(body)

      Req.Test.json(conn, %{id: "333"})
    end)

    assert {:ok, %{message_key: "333"}} =
             Client.send(
               connection,
               %{channel_key: "111", thread_key: "222", guild_key: "9"},
               "send",
               %{text: "@everyone hello"}
             )

    Req.Test.verify!(__MODULE__)
  end

  test "rate limit is explicit and is not retried", %{connection: connection} do
    Req.Test.expect(__MODULE__, fn conn ->
      conn |> Plug.Conn.put_status(429) |> Req.Test.json(%{retry_after: 1.25})
    end)

    assert {:error, {:rate_limited, 1250}} =
             Client.send(connection, %{channel_key: "111"}, "send", %{text: "hello"})

    Req.Test.verify!(__MODULE__)
  end

  test "ambiguous transport and server failures never look delivered", %{connection: connection} do
    Req.Test.stub(__MODULE__, fn conn ->
      Plug.Conn.send_resp(conn, 503, "secret upstream detail")
    end)

    assert {:error, {:uncertain, {:http_status, 503}}} =
             Client.send(connection, %{channel_key: "111"}, "send", %{text: "hello"})

    Req.Test.stub(__MODULE__, fn conn -> Req.Test.transport_error(conn, :timeout) end)

    assert {:error, {:uncertain, :transport_failure}} =
             Client.send(connection, %{channel_key: "111"}, "send", %{text: "hello"})
  end

  test "permission errors are safe actionable diagnostics", %{connection: connection} do
    Req.Test.stub(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 403, "private detail") end)

    assert {:error, {:rejected, :missing_access_or_permissions}} =
             Client.send(connection, %{channel_key: "111"}, "send", %{text: "hello"})
  end

  test "edit and reaction use escaped provider routes", %{connection: connection} do
    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "PATCH"
      assert conn.request_path == "/api/v10/channels/111/messages/333"
      Req.Test.json(conn, %{id: "333"})
    end)

    assert {:ok, %{message_key: "333"}} =
             Client.send(connection, %{channel_key: "111"}, "edit", %{
               text: "changed",
               external_message_key: "333"
             })

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.method == "PUT"
      assert String.ends_with?(conn.request_path, "/reactions/name%3A444/@me")
      Plug.Conn.send_resp(conn, 204, "")
    end)

    assert {:ok, %{message_key: "333"}} =
             Client.send(connection, %{channel_key: "111"}, "reaction_add", %{
               emoji: "name:444",
               external_message_key: "333"
             })

    Req.Test.verify!(__MODULE__)
  end

  test "upload sends admitted bytes with a server-derived safe filename", %{
    connection: connection
  } do
    root = Path.join(System.tmp_dir!(), "discordUpload#{System.unique_integer([:positive])}")
    previous = Application.get_env(:web_app, :channel_media_root)
    Application.put_env(:web_app, :channel_media_root, root)

    on_exit(fn ->
      File.rm_rf(root)

      if previous,
        do: Application.put_env(:web_app, :channel_media_root, previous),
        else: Application.delete_env(:web_app, :channel_media_root)
    end)

    {:ok, artifact} = WebApp.Channels.Media.admit("GIF89a-fixture")

    Req.Test.expect(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert body =~ "GIF89a-fixture"
      assert body =~ artifact.id <> ".gif"
      assert body =~ "files[0]"
      refute body =~ "../../evil"
      Req.Test.json(conn, %{id: "999"})
    end)

    assert {:ok, %{message_key: "999"}} =
             Client.send(connection, %{channel_key: "111"}, "upload", %{
               artifact: Map.put(artifact, :filename, "../../evil"),
               text: "animation"
             })

    Req.Test.verify!(__MODULE__)
  end

  test "invalid destinations, oversized text, paths and unsupported operations fail before HTTP",
       %{connection: connection} do
    assert {:error, {:rejected, :invalid_destination}} =
             Client.send(connection, %{channel_key: "../users/@me"}, "send", %{text: "hello"})

    assert {:error, {:rejected, :message_too_long}} =
             Client.send(connection, %{channel_key: "111"}, "send", %{
               text: String.duplicate("a", 2001)
             })

    assert {:error, {:rejected, :invalid_artifact}} =
             Client.send(connection, %{channel_key: "111"}, "upload", %{
               artifact: %{id: "/etc/passwd"}
             })

    assert {:error, {:rejected, :unsupported_operation}} =
             Client.send(connection, %{channel_key: "111"}, "unsupported", %{})
  end
end
