defmodule WebApp.Channels.MediaIngressTest do
  use WebApp.Channels.ProviderCase
  alias WebApp.Channels.{Media, MediaIngress}
  alias WebApp.Channels.Discord.Events

  setup do
    root = Path.join(System.tmp_dir!(), "mediaIngress#{System.unique_integer([:positive])}")

    values = [
      channel_media_root: root,
      media_req_options: [plug: {Req.Test, __MODULE__}],
      telegram_req_options: [plug: {Req.Test, __MODULE__}]
    ]

    previous = Map.new(values, fn {key, _} -> {key, Application.get_env(:web_app, key)} end)
    for {key, value} <- values, do: Application.put_env(:web_app, key, value)

    on_exit(fn ->
      File.rm_rf(root)

      for {key, value} <- previous do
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

  test "thread attachments keep their source identity after routing to the parent binding", %{
    media_connection: c
  } do
    png = <<137, 80, 78, 71, 13, 10, 26, 10, 0, 0>>
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, png) end)
    routed = %{event() | channel_key: "parent", thread_key: "20"}
    assert {:ok, %{"images" => [_image]}} = MediaIngress.prepare(c, routed)
    corrupted = put_in(routed, [:metadata, :attachments, Access.at(0), :channel_id], "parent")
    assert {:error, :attachment_identity_mismatch} = MediaIngress.prepare(c, corrupted)
  end

  test "JPEG and WebP go inline while larger images remain available by path", %{
    media_connection: c
  } do
    for {data, mime} <- [
          {<<255, 216, 255, "jpeg">>, "image/jpeg"},
          {<<"RIFF", 0, 0, 0, 0, "WEBPfixture">>, "image/webp"}
        ] do
      Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, data) end)
      assert {:ok, %{"images" => [image]}} = MediaIngress.prepare(c, event())
      assert image == %{"type" => "image", "data" => Base.encode64(data), "mimeType" => mime}
      assert File.ls!(Application.fetch_env!(:web_app, :channel_media_root)) == []
    end

    large = <<137, "PNG\r\n", 26, 10>> <> :binary.copy("x", 5_000_000)
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, large) end)
    assert {:ok, %{"message" => message} = input} = MediaIngress.prepare(c, event())
    assert Map.keys(input) == ["message"]
    assert File.read!(attachment_path(message)) == large
    Req.Test.verify!(__MODULE__)
  end

  test "admitted media does not recheck sender or destination allowlists", %{media_connection: c} do
    c = %{c | allowed_sender_ids: [], allowed_destination_ids: []}
    png = <<137, 80, 78, 71, 13, 10, 26, 10, 0>>
    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, png) end)

    assert {:ok, %{"images" => [_image]}} = MediaIngress.prepare(c, event())
    Req.Test.verify!(__MODULE__)
  end

  test "foreign attachment path or metadata cannot cause downloads", %{media_connection: c} do
    event = event()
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

  test "provider filenames and content types do not override generic byte classification", %{
    media_connection: c
  } do
    event = event()
    [item] = event.metadata.attachments
    item = Map.merge(item, %{content_type: "image/png", filename: "../../forged.png"})
    event = %{event | metadata: %{attachments: [item]}}

    Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "generic bytes") end)
    assert {:ok, %{"message" => message} = input} = MediaIngress.prepare(c, event)
    assert Map.keys(input) == ["message"]
    assert message =~ "application/octet-stream"
    assert File.read!(attachment_path(message)) == "generic bytes"
    Req.Test.verify!(__MODULE__)
  end

  test "Telegram getFile resolves provider IDs before giving Pi a local document path", %{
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
      "text" => "caption"
    }

    Req.Test.expect(__MODULE__, fn conn ->
      assert String.ends_with?(conn.request_path, "/getFile")
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert Jason.decode!(body) == %{"file_id" => "opaqueDoc"}

      Req.Test.json(conn, %{
        ok: true,
        result: %{file_id: "opaqueDoc", file_path: "docs/server.pdf", file_size: 10}
      })
    end)

    Req.Test.expect(__MODULE__, fn conn ->
      assert String.ends_with?(conn.request_path, "/docs/server.pdf")
      Plug.Conn.send_resp(conn, 200, "%PDF-document")
    end)

    assert {:ok, %{"message" => message}} = MediaIngress.prepare(c, event)
    assert String.starts_with?(message, "caption\n")
    assert File.read!(attachment_path(message)) == "%PDF-document"

    Req.Test.verify!(__MODULE__)
  end

  test "combined generic attachment bytes are bounded and partial files are deleted", %{
    media_connection: c
  } do
    event = event()
    [first] = event.metadata.attachments
    second = %{first | id: "51", url: "https://cdn.discordapp.com/attachments/20/51/file"}
    event = %{event | metadata: %{attachments: [first, second]}}

    for _ <- 1..2 do
      Req.Test.expect(__MODULE__, fn conn ->
        Plug.Conn.send_resp(conn, 200, :binary.copy("x", 5_000_001))
      end)
    end

    assert {:error, :media_too_large} = MediaIngress.prepare(c, event)
    assert {:ok, []} = File.ls(Application.fetch_env!(:web_app, :channel_media_root))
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

  test "GIFs and documents have readable absolute paths; plain text needs no download", %{
    media_connection: c
  } do
    for data <- [
          "GIF89a-animation",
          "%PDF-document",
          <<80, 75, 3, 4, "word-document">>,
          "text file"
        ] do
      Req.Test.expect(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, data) end)
      assert {:ok, %{"message" => message} = input} = MediaIngress.prepare(c, event())
      path = attachment_path(message)
      assert Path.type(path) == :absolute
      assert File.read!(path) == data
      assert Map.keys(input) == ["message"]
      assert Path.dirname(path) == Application.fetch_env!(:web_app, :channel_media_root)
      assert :ok = Media.delete(Path.basename(path))
    end

    assert {:ok, %{"message" => "caption"}} = MediaIngress.prepare(c, %{event() | metadata: %{}})
    Req.Test.verify!(__MODULE__)
  end

  defp attachment_path(message) do
    assert [_, encoded] = Regex.run(~r/Private attachment path: ("[^"\n]+");/, message)
    Jason.decode!(encoded)
  end
end
