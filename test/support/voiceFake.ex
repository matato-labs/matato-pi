defmodule WebApp.Channels.Discord.VoiceFake do
  defp owner, do: Application.fetch_env!(:web_app, :discord_voice_test_owner)

  def join(connection, guild, channel) do
    send(owner(), {:join, connection.epoch, guild, channel})
    :ok
  end

  def leave(connection, guild) do
    send(owner(), {:leave, connection.epoch, guild})
    :ok
  end

  def listen(_, _, _), do: :ok
  def fence(_, _, :session1), do: :ok

  def status(_, _) do
    send(owner(), {:status, self()})

    receive do
      {:ready, session} -> {:ready, session}
    end
  end

  def pull(_, _) do
    send(owner(), {:pull, self()})

    receive do
      {:packet, result} -> result
    end
  end

  def encode(packets), do: "OggS" <> IO.iodata_to_binary(packets)

  def play(_, guild, bytes, :session1) do
    send(owner(), {:play, guild, bytes})
    :ok
  end

  def stop(_, guild) do
    send(owner(), {:stop, guild})
    :ok
  end

  def transcribe(artifact) do
    send(owner(), {:transcribe, self(), artifact})

    receive do
      {:text, text} -> {:ok, text}
    end
  end

  def synthesize_audio(text) do
    send(owner(), {:synthesize, self(), text})

    receive do
      :synthesize -> {:ok, "OggSspeech"}
    end
  end
end
