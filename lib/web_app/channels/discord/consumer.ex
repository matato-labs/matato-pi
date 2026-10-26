defmodule WebApp.Channels.Discord.Consumer do
  @moduledoc false
  @behaviour Nostrum.Consumer

  alias WebApp.Channels.Discord.Events

  @impl true
  def handle_event({:INTERACTION_CREATE, payload, %{bot_options: options}}),
    do: WebApp.Channels.Discord.Interactions.handle(options, payload)

  def handle_event({:VOICE_STATE_UPDATE, payload, %{bot_options: options}}) do
    bot_id =
      case Nostrum.Cache.Me.get() do
        %{id: id} -> to_string(id)
        _ -> ""
      end

    WebApp.Channels.Discord.LiveVoice.provider_state(options, payload, bot_id)
  end

  def handle_event({name, payload, %{bot_options: options} = state}) do
    sequence = "#{Map.get(state, :session, "")}:#{Map.get(state, :seq, "")}"

    case Events.normalize(name, payload, sequence) do
      {:ok, event} ->
        WebApp.Channels.receive_event(
          options.channel_connection_id,
          options.channel_connection_epoch,
          event
        )

      _ ->
        :ok
    end
  end

  def handle_event(_), do: :ok
end
