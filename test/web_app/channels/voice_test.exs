defmodule WebApp.Channels.VoiceTest do
  use WebApp.Channels.ProviderCase
  alias WebApp.Channels.{Media, Voice}

  setup %{connection: connection} do
    root = Path.join(System.tmp_dir!(), "channelVoice#{System.unique_integer([:positive])}")
    keys = [:channel_stt, :channel_tts, :channel_media_root, :voice_req_options]
    previous = Map.new(keys, &{&1, Application.get_env(:web_app, &1)})
    Application.delete_env(:web_app, :channel_stt)
    Application.delete_env(:web_app, :channel_tts)
    Application.put_env(:web_app, :channel_media_root, root)
    Application.put_env(:web_app, :voice_req_options, plug: {Req.Test, __MODULE__})

    on_exit(fn ->
      File.rm_rf(root)

      for {key, value} <- previous do
        if value,
          do: Application.put_env(:web_app, key, value),
          else: Application.delete_env(:web_app, key)
      end
    end)

    %{config: %{provider: "openai", model: "explicit-model", secret_ref: connection.secret_ref}}
  end

  test "voice providers and live calls fail closed by default" do
    assert {:error, :voice_provider_not_configured} = Voice.transcribe("anything")
    assert {:error, :voice_provider_not_configured} = Voice.synthesize("hello")

    assert %{implemented: true, live_verified: false} = Voice.live_capabilities()
    assert {:error, :voice_policy_required} = Voice.live_action(%{}, %{"action" => "join"})
  end

  test "STT sends only admitted audio to an explicit provider", %{config: config} do
    Application.put_env(:web_app, :channel_stt, config)
    {:ok, artifact} = Media.admit("OggSfixture")

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path == "/v1/audio/transcriptions"
      assert conn.host == "api.openai.com"
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert body =~ "explicit-model"
      assert body =~ "OggSfixture"
      Req.Test.json(conn, %{text: "spoken text"})
    end)

    assert {:ok, "spoken text"} = Voice.transcribe(artifact)
    assert {:error, :invalid_artifact} = Voice.transcribe("/etc/passwd")
    Req.Test.verify!(__MODULE__)
  end

  test "TTS returns a private artifact and redacts provider errors", %{config: config} do
    Application.put_env(:web_app, :channel_tts, Map.put(config, :voice, "configured-voice"))

    Req.Test.expect(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)

      assert %{"input" => "hello", "response_format" => "opus", "voice" => "configured-voice"} =
               Jason.decode!(body)

      Plug.Conn.send_resp(conn, 200, "OggSspeech")
    end)

    assert {:ok, artifact} = Voice.synthesize("hello")
    assert {:ok, "OggSspeech", %{content_type: "audio/ogg"}} = Media.read(artifact)

    Req.Test.stub(__MODULE__, fn conn ->
      Plug.Conn.send_resp(conn, 401, "private token detail")
    end)

    assert {:error, {:voice_provider_rejected, 401}} = Voice.synthesize("hello")
    assert {:error, :invalid_speech_text} = Voice.synthesize(String.duplicate("a", 4001))
    Req.Test.verify!(__MODULE__)
  end
end
