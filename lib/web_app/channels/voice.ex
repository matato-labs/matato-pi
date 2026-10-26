defmodule WebApp.Channels.Voice do
  @moduledoc """
  Voice-note STT/TTS with explicit provider configuration, disabled by default.
  Configure `:channel_stt` as `%{provider: "openai", secret_ref: "...", model: "..."}`
  and `:channel_tts` with the same fields plus `voice: "..."`. Secrets are Settings
  references, not tokens. Inputs/outputs use Media artifacts. Nothing executes a
  transcript or joins a call automatically; channel admission remains mandatory.
  """
  alias WebApp.Channels.Media

  def transcribe(artifact) do
    with {:ok, config, token} <- configured(:channel_stt),
         {:ok, data, %{content_type: "audio/" <> _} = info} <- Media.read(artifact) do
      options = [
        form_multipart: [
          {"model", config.model},
          {"file", {data, filename: info.filename, content_type: info.content_type}}
        ]
      ]

      case request("transcriptions", token, options) do
        {:ok, %{status: 200, body: %{"text" => text}}} when is_binary(text) -> {:ok, text}
        result -> failure(result)
      end
    else
      {:ok, _, _} -> {:error, :unsupported_audio}
      error -> error
    end
  end

  def synthesize(text) do
    with {:ok, audio} <- synthesize_audio(text), do: Media.admit(audio)
  end

  @doc "Bounded Ogg/Opus bytes for immediate live playback, without retained artifact allocation."
  def synthesize_audio(text) when is_binary(text) and byte_size(text) in 1..4000 do
    with {:ok, config, token} <- configured(:channel_tts),
         {:ok, voice} <- Map.fetch(config, :voice) do
      options = [
        json: %{model: config.model, voice: voice, input: text, response_format: "opus"},
        raw: true,
        compressed: false,
        into: &bounded_audio/2
      ]

      case request("speech", token, options) do
        {:ok, %{status: 200, body: "OggS" <> _ = audio}} -> {:ok, audio}
        {:ok, %{status: 200}} -> {:error, :unsupported_audio}
        result -> failure(result)
      end
    else
      :error -> {:error, :voice_not_configured}
      error -> error
    end
  end

  def synthesize_audio(_), do: {:error, :invalid_speech_text}

  @doc "Application pipeline implemented; live provider interoperability has not been verified."
  def live_capabilities do
    %{
      implemented: true,
      live_verified: false,
      actions: ["join", "listen", "speak", "interrupt", "leave"],
      requirements: [:explicit_static_voice_policy, :running_gateway, :dave, :configured_stt_tts],
      limits: %{overlap: :drop, queued_jobs: 0, utterance_seconds: 10, inactivity_seconds: 60}
    }
  end

  defdelegate live_action(connection, action), to: WebApp.Channels.Discord.LiveVoice, as: :action

  defp configured(key) do
    case Application.get_env(:web_app, key) do
      %{provider: "openai", secret_ref: ref, model: model} = config
      when is_binary(model) and model != "" ->
        with {:ok, token} <- WebApp.Settings.fetch_secret(ref), do: {:ok, config, token}

      nil ->
        {:error, :voice_provider_not_configured}

      _ ->
        {:error, :unsupported_voice_provider}
    end
  end

  defp request(endpoint, token, options) do
    transport = Application.get_env(:web_app, :voice_req_options, [])

    Req.post(
      Keyword.merge(
        transport,
        options ++
          [
            url: "https://api.openai.com/v1/audio/" <> endpoint,
            headers: [{"authorization", "Bearer " <> token}],
            retry: false,
            redirect: false,
            receive_timeout: 60_000
          ]
      )
    )
  end

  defp bounded_audio({:data, data}, {request, response}) do
    body = (response.body || "") <> data

    if byte_size(body) <= 10_000_000 do
      {:cont, {request, %{response | body: body}}}
    else
      {:halt, {request, %{response | status: 413, body: ""}}}
    end
  end

  defp failure({:ok, %{status: 413}}), do: {:error, :media_too_large}
  defp failure({:ok, %{status: status}}), do: {:error, {:voice_provider_rejected, status}}
  defp failure({:error, _}), do: {:error, :voice_provider_unavailable}
end
