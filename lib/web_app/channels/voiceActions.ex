defmodule WebApp.Channels.VoiceActions do
  @moduledoc false
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, Voice}
  alias WebApp.Channels.Discord.LiveVoice
  alias WebApp.Data.Repo

  @actions ~w(voice_join voice_listen voice_speak voice_interrupt voice_leave)

  def capabilities(connection, binding) do
    with {:ok, policy} <- LiveVoice.policy(connection),
         true <- to_string(policy.guild) == binding.guild_key,
         true <- binding.scope_key in policy.participants do
      @actions
    else
      _ -> []
    end
  end

  def perform(context, %{"action" => action} = params) when action in @actions do
    with {:ok, %{binding_id: id, epoch: epoch}} <-
           Channels.perform_action(context, %{"action" => "status"}),
         %Binding{state: "active", epoch: ^epoch} = binding <- Repo.get(Binding, id),
         %Connection{enabled: true, state: "connected"} = connection <-
           Repo.get(Connection, binding.connection_id),
         true <- action in capabilities(connection, binding),
         true <- Map.keys(params) -- ["action", "text", "request_key"] == [],
         :ok <- speech_text(action, params) do
      # Live controls are process-lifetime requests, never automatically retried or rejoined.
      Voice.live_action(
        connection,
        Map.put(Map.take(params, ["text"]), "action", String.replace_prefix(action, "voice_", ""))
      )
    else
      {:error, _} = error -> error
      _ -> {:error, :forbidden_or_stale}
    end
  end

  def perform(_context, _params), do: {:error, :unsupported_action}

  defp speech_text("voice_speak", %{"text" => text})
       when is_binary(text) and byte_size(text) in 1..4000, do: :ok

  defp speech_text("voice_speak", _params), do: {:error, :invalid_speech_text}
  defp speech_text(_action, %{"text" => _text}), do: {:error, :unsupported_action_options}
  defp speech_text(_action, _params), do: :ok
end
