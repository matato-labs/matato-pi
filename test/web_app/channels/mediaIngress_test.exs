defmodule WebApp.Channels.MediaIngressTest do
  use WebApp.Channels.ProviderCase
  alias WebApp.Channels.{Media, MediaIngress}
  alias WebApp.Channels.Discord.Events

  setup do
    root = Path.join(System.tmp_dir!(), "mediaIngress#{System.unique_integer([:positive])}")

    values = [
      channel_media_root: root,
      media_req_options: [plug: {Req.Test, __MODULE__}],
      voice_req_options: [plug: {Req.Test, __MODULE__}],
      telegram_req_options: [plug: {Req.Test, __MODULE__}]
    ]

    previous = Map.new(values, fn {key, _} -> {key, Application.get_env(:web_app, key)} end)
    for {key, value} <- values, do: Application.put_env(:web_app, key, value)
    old_stt = Application.get_env(:web_app, :channel_stt)

    on_exit(fn ->
      File.rm_rf(root)

      for {key, value} <- Map.put(previous, :channel_stt, old_stt) do
        if value,
          do: Application.put_env(:web_app, key, value),
          else: Application.delete_env(:web_app, key)
      end
    end)

    %{
      media_connection: %{
        provider: "discord",
        allowed_sender_ids: ["42"],
        allowed_destination_ids: ["20"]
      }
    }
  end

  defp event do
    {:ok, event} =
      Events.normalize(:MESSAGE_CREATE, %{
        "id" => "30",
        "channel_id" => "20",
        "author" => %{"id" => "42"},
        "content" => "caption",
        "attachments" => [
          %{"id" => "50", "url" => "https://cdn.discordapp.com/attachments/20/50/file"}
        ]
      })

    event
  end

  test "provider identities survive normalization and persisted JSON; images use supported RPC fields",
       %{media_connection: c} do
    png = <<137, 80, 78, 71, 13, 10, 26, 10, 0, 0>>
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, png) end)
    event = event()

    assert [%{provider: "discord", id: "50", channel_id: "20", message_id: "30"}] =
             event.metadata.attachments

    persisted = event |> Jason.encode!() |> Jason.decode!()

    assert {:ok, %{"message" => "caption", "images" => [image]}} =
             MediaIngress.prepare(c, persisted)

    assert image == %{"type" => "image", "mimeType" => "image/png", "data" => Base.encode64(png)}
    Req.Test.verify!(__MODULE__)
  end

  test "foreign attachment path, actor or metadata cannot cause downloads", %{media_connection: c} do
    event = event()
    assert {:error, :media_policy_rejected} = MediaIngress.prepare(c, %{event | actor_key: "999"})
    [item] = event.metadata.attachments

    forged = %{
      event
      | metadata: %{
          attachments: [%{item | url: "https://cdn.discordapp.com/attachments/999/50/file"}]
        }
    }

    assert {:error, :attachment_identity_mismatch} = MediaIngress.prepare(c, forged)
    forged = %{event | metadata: %{attachments: [%{item | message_id: "other"}]}}
    assert {:error, :attachment_identity_mismatch} = MediaIngress.prepare(c, forged)
    forged = %{event | metadata: %{attachments: List.duplicate(item, 5)}}
    assert {:error, :media_policy_rejected} = MediaIngress.prepare(c, forged)
  end

  test "audio is transcribed, not sent as invented Pi audio data", %{
    connection: connection,
    media_connection: c
  } do
    Application.put_env(:web_app, :channel_stt, %{
      provider: "openai",
      model: "explicit",
      secret_ref: connection.secret_ref
    })

    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "OggSvoice") end)

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.host == "api.openai.com"
      Req.Test.json(conn, %{text: "spoken words"})
    end)

    assert {:ok, %{"message" => "caption\n[Audio transcript]\nspoken words"} = input} =
             MediaIngress.prepare(c, event())

    refute Map.has_key?(input, "audio")
    Req.Test.verify!(__MODULE__)
  end

  test "Telegram getFile resolves provider IDs before private download and STT", %{
    connection: connection
  } do
    c =
      Map.merge(connection, %{
        provider: "telegram",
        allowed_sender_ids: ["42"],
        allowed_destination_ids: ["20"]
      })

    metadata =
      WebApp.Channels.Telegram.Media.metadata(%{
        "chat" => %{"id" => 20},
        "message_id" => 30,
        "voice" => %{"file_id" => "opaqueVoice"}
      })

    event = %{
      "metadata" => metadata,
      "actor_key" => "42",
      "channel_key" => "20",
      "external_message_key" => "30",
      "text" => "caption"
    }

    Application.put_env(:web_app, :channel_stt, %{
      provider: "openai",
      model: "explicit",
      secret_ref: connection.secret_ref
    })

    Req.Test.expect(__MODULE__, fn conn ->
      assert String.ends_with?(conn.request_path, "/getFile")
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert Jason.decode!(body) == %{"file_id" => "opaqueVoice"}

      Req.Test.json(conn, %{
        ok: true,
        result: %{file_id: "opaqueVoice", file_path: "voice/server.ogg", file_size: 10}
      })
    end)

    Req.Test.expect(__MODULE__, fn conn ->
      assert String.ends_with?(conn.request_path, "/voice/server.ogg")
      Plug.Conn.send_resp(conn, 200, "OggSvoice")
    end)

    Req.Test.expect(__MODULE__, fn conn -> Req.Test.json(conn, %{text: "telegram speech"}) end)

    assert {:ok, %{"message" => "caption\n[Audio transcript]\ntelegram speech"}} =
             MediaIngress.prepare(c, event)

    Req.Test.verify!(__MODULE__)
  end

  test "Telegram foreign identity, unsafe server paths and oversized files fail closed", %{
    connection: connection
  } do
    c =
      Map.merge(connection, %{
        provider: "telegram",
        allowed_sender_ids: ["42"],
        allowed_destination_ids: ["20"]
      })

    metadata =
      WebApp.Channels.Telegram.Media.metadata(%{
        "chat" => %{"id" => 20},
        "message_id" => 30,
        "document" => %{"file_id" => "opaqueDoc"}
      })

    event = %{
      "metadata" => metadata,
      "actor_key" => "42",
      "channel_key" => "20",
      "external_message_key" => "30",
      "text" => ""
    }

    assert {:error, :attachment_identity_mismatch} =
             MediaIngress.prepare(c, %{event | "external_message_key" => "other"})

    for file <- [
          %{file_id: "foreign", file_path: "docs/server.pdf"},
          %{file_id: "opaqueDoc", file_path: "docs/server.pdf", file_size: 10_000_001},
          %{file_id: "opaqueDoc", file_path: "../../etc/passwd"}
        ] do
      Req.Test.expect(__MODULE__, fn conn -> Req.Test.json(conn, %{ok: true, result: file}) end)
      assert {:error, reason} = MediaIngress.prepare(c, event)
      assert reason in [:invalid_provider_file, :invalid_provider_path]
    end

    Req.Test.verify!(__MODULE__)
  end

  test "a later failed attachment deletes documents retained by a partial preparation", %{
    media_connection: c
  } do
    event = event()
    [first] = event.metadata.attachments
    second = %{first | id: "51", url: "https://cdn.discordapp.com/attachments/20/51/file"}
    event = %{event | metadata: %{attachments: [first, second]}}
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "%PDF-document") end)
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 500, "provider failure") end)
    assert {:error, {:download_rejected, 500}} = MediaIngress.prepare(c, event)
    assert {:ok, []} = File.ls(Application.fetch_env!(:web_app, :channel_media_root))
    Req.Test.verify!(__MODULE__)
  end

  test "documents become bounded private artifact references; plain text requires no download", %{
    media_connection: c
  } do
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "%PDF-document") end)
    assert {:ok, %{"message" => message}} = MediaIngress.prepare(c, event())
    assert [_, id] = Regex.run(~r/Private attachment artifact: ([A-Za-z0-9_-]+);/, message)
    assert {:ok, "%PDF-document", _} = Media.read(id)
    assert :ok = Media.delete(id)
    assert {:ok, %{"message" => "caption"}} = MediaIngress.prepare(c, %{event() | metadata: %{}})
    Req.Test.verify!(__MODULE__)
  end
end
