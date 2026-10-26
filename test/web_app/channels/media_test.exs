defmodule WebApp.Channels.MediaTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels.Media

  setup do
    root = Path.join(System.tmp_dir!(), "channelMedia#{System.unique_integer([:positive])}")
    previous = Application.get_env(:web_app, :channel_media_root)
    Application.put_env(:web_app, :channel_media_root, root)
    Application.put_env(:web_app, :media_req_options, plug: {Req.Test, __MODULE__})
    {:ok, _} = Application.ensure_all_started(:req)

    on_exit(fn ->
      File.rm_rf(root)

      if previous,
        do: Application.put_env(:web_app, :channel_media_root, previous),
        else: Application.delete_env(:web_app, :channel_media_root)

      Application.delete_env(:web_app, :media_req_options)
    end)

    %{root: root}
  end

  test "artifacts use private bounded storage and ignore caller filenames", %{root: root} do
    data = <<137, "PNG\r\n", 26, 10, "fixture">>
    assert {:ok, artifact} = Media.admit(data)
    assert artifact.content_type == "image/png"

    assert {:ok, ^data, info} =
             Media.read(%{id: artifact.id, filename: "../../evil", content_type: "text/html"})

    assert info.filename == artifact.id <> ".png"
    assert {:ok, %{mode: mode}} = File.stat(root)
    assert Bitwise.band(mode, 0o777) == 0o700
    assert {:ok, %{mode: mode}} = File.stat(Path.join(root, artifact.id))
    assert Bitwise.band(mode, 0o777) == 0o600
    assert :ok = Media.delete(artifact)
    assert {:error, :invalid_artifact} = Media.read(artifact)
  end

  test "path traversal, symlinks, oversize and quota exhaustion are refused", %{root: root} do
    assert {:error, :invalid_artifact} = Media.read("../../etc/passwd")
    assert {:error, :media_too_large} = Media.admit(:binary.copy("x", 10_000_001))
    assert {:error, :empty_artifact} = Media.admit(<<>>)
    assert {:ok, artifact} = Media.admit("safe")
    File.rm!(Path.join(root, artifact.id))
    File.ln_s!("/etc/passwd", Path.join(root, artifact.id))
    assert {:error, :invalid_artifact} = Media.read(artifact)
    assert {:error, :unsafe_media_store} = Media.admit("another")
    File.rm!(Path.join(root, artifact.id))

    File.open!(Path.join(root, "quota"), [:write], fn file ->
      :file.position(file, 100_000_000)
      IO.binwrite(file, "x")
    end)

    assert {:error, :storage_quota} = Media.admit("another")
  end

  test "artifact count is bounded and a symlinked root is refused", %{root: root} do
    File.mkdir_p!(root)
    for number <- 1..1000, do: File.write!(Path.join(root, Integer.to_string(number)), "x")
    assert {:error, :storage_quota} = Media.admit("another")
    File.rm_rf!(root)
    target = root <> "Target"
    File.mkdir_p!(target)
    File.ln_s!(target, root)
    on_exit(fn -> File.rm_rf(target) end)
    assert {:error, :unsafe_media_root} = Media.admit("another")
  end

  test "downloads allow only exact Discord attachment hosts and do not follow redirects" do
    for url <- [
          "http://cdn.discordapp.com/attachments/a",
          "https://cdn.discordapp.com.evil/attachments/a",
          "https://cdn.discordapp.com@127.0.0.1/attachments/a",
          "https://cdn.discordapp.com:8443/attachments/a",
          "https://cdn.discordapp.com/api/secrets",
          "file:///etc/passwd"
        ] do
      assert {:error, :untrusted_media_url} = Media.download(:discord, url)
    end

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.host == "cdn.discordapp.com"

      conn
      |> Plug.Conn.put_resp_header("location", "http://127.0.0.1/private")
      |> Plug.Conn.send_resp(302, "")
    end)

    assert {:error, {:download_rejected, 302}} =
             Media.download(:discord, "https://cdn.discordapp.com/attachments/1/2/a")

    Req.Test.verify!(__MODULE__)
  end

  test "downloads are admitted and streaming bodies are size bounded" do
    Req.Test.stub(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "OggSfixture") end)

    assert {:ok, artifact} =
             Media.download(:discord, "https://cdn.discordapp.com/attachments/1/2/a")

    assert {:ok, "OggSfixture", %{content_type: "audio/ogg"}} = Media.read(artifact)

    Req.Test.stub(__MODULE__, fn conn ->
      Plug.Conn.send_resp(conn, 200, :binary.copy("x", 10_000_001))
    end)

    assert {:error, :media_too_large} =
             Media.download(:discord, "https://cdn.discordapp.com/attachments/1/2/a")
  end

  test "bounded ffmpeg conversion produces an admitted Opus voice note" do
    samples = :binary.copy(<<0, 0>>, 320)
    size = byte_size(samples)

    wav =
      <<"RIFF", 36 + size::little-32, "WAVEfmt ", 16::little-32, 1::little-16, 1::little-16,
        16_000::little-32, 32_000::little-32, 2::little-16, 16::little-16, "data",
        size::little-32, samples::binary>>

    assert {:ok, source} = Media.admit(wav)

    if System.find_executable("ffmpeg") && System.find_executable("timeout") do
      assert {:ok, converted} = Media.to_voice_note(source)
      assert {:ok, <<"OggS", _::binary>>, %{content_type: "audio/ogg"}} = Media.read(converted)
    else
      assert {:error, :conversion_tools_unavailable} = Media.to_voice_note(source)
    end
  end

  test "conversion rejects non audio and arbitrary paths" do
    assert {:ok, artifact} = Media.admit("not audio")
    assert {:error, :unsupported_audio} = Media.to_voice_note(artifact)
    assert {:error, :unsupported_audio} = Media.to_voice_note("/etc/passwd")
  end
end
