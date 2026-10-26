defmodule WebApp.Channels.Discord.Interactions do
  @moduledoc """
  Token-free bounded ACK reservation, supervised before Nostrum so shard restarts
  retain attempts. Refuse interactions created before this gate started or older
  than 2.5s: after a full restart, old attempts are uncertain, never blindly replayed.
  At most 2048 reservations, retained through the initial response deadline.
  Tokens only cross the one-shot transport call, never state/metadata/admission.
  Basic Gateway commands: /help and /status. Unknown commands/components receive
  an ephemeral unsupported response. No command registry is provisioned here.
  """
  use GenServer
  alias WebApp.Channels.Discord.{Events, InteractionTransport}
  @discord_epoch 1_420_070_400_000

  def name(id, epoch), do: {:global, {__MODULE__, id, epoch}}

  def start_link(connection),
    do: GenServer.start_link(__MODULE__, connection, name: name(connection.id, connection.epoch))

  def handle(options, payload) do
    with {:ok, event} <- Events.normalize(:INTERACTION_CREATE, payload),
         :ok <- reserve(options, event) do
      response = response(event)

      transport =
        Application.get_env(:web_app, :discord_interaction_transport, InteractionTransport)

      outcome = safe_respond(transport, field(payload, :id), field(payload, :token), response)

      GenServer.call(
        name(options.channel_connection_id, options.channel_connection_epoch),
        {:outcome, event.external_message_key, outcome},
        500
      )

      admit(options, event, outcome)
    end
  catch
    :exit, _ -> {:error, :interaction_ack_uncertain}
  end

  defp reserve(options, event),
    do:
      GenServer.call(
        name(options.channel_connection_id, options.channel_connection_epoch),
        {:reserve, event},
        500
      )

  @impl true
  def init(connection), do: {:ok, %{connection: connection, started: now(), attempts: %{}}}

  @impl true
  def handle_call({:reserve, event}, _from, state) do
    now = now()
    attempts = Map.filter(state.attempts, fn {_id, {timestamp, _}} -> now - timestamp < 3000 end)
    state = %{state | attempts: attempts}
    id = event.external_message_key

    cond do
      not authorized?(state.connection, event) ->
        {:reply, {:error, :interaction_forbidden}, state}

      Map.has_key?(attempts, id) ->
        {_, outcome} = attempts[id]
        {:reply, {:error, {:interaction_already_attempted, outcome}}, state}

      not fresh?(id, state.started, now) ->
        {:reply, {:error, :interaction_expired_or_restart_uncertain}, state}

      map_size(attempts) >= 2048 ->
        {:reply, {:error, :interaction_ack_capacity}, state}

      true ->
        {:reply, :ok, %{state | attempts: Map.put(attempts, id, {now, :uncertain})}}
    end
  end

  def handle_call({:outcome, id, outcome}, _from, state) do
    attempts = Map.replace(state.attempts, id, {now(), outcome})
    {:reply, :ok, %{state | attempts: attempts}}
  end

  defp authorized?(connection, event),
    do:
      connection.enabled and
        event.actor_key in connection.allowed_sender_ids and
        event.channel_key in connection.allowed_destination_ids

  defp fresh?(id, started, now) do
    case Integer.parse(id) do
      {snowflake, ""} when snowflake > 0 ->
        created = Bitwise.bsr(snowflake, 22) + @discord_epoch
        created > started and created <= now and now - created < 2500

      _ ->
        false
    end
  end

  defp supported?(event),
    do: field(event.metadata, :interaction_type) == 2 and event.text in ["/help", "/status"]

  defp response(event) do
    case field(event.metadata, :interaction_type) do
      4 ->
        %{type: 8, data: %{choices: []}}

      _ ->
        text =
          if supported?(event),
            do: "Request received; a response follows in this channel.",
            else: "Unsupported interaction. Available commands: /help, /status."

        %{type: 4, data: %{content: text, flags: 64, allowed_mentions: %{parse: []}}}
    end
  end

  defp admit(options, event, :ok) do
    if supported?(event) do
      event = %{event | metadata: Map.put(event.metadata, :gateway_ack_state, "answered")}

      receiver =
        Application.get_env(
          :web_app,
          :discord_interaction_receiver,
          &WebApp.Channels.receive_event/3
        )

      receiver.(options.channel_connection_id, options.channel_connection_epoch, event)
    else
      {:ok, :unsupported_interaction_acknowledged}
    end
  end

  defp admit(_options, _event, error), do: error

  defp safe_respond(transport, id, token, response)
       when is_binary(token) and byte_size(token) > 0 do
    transport.respond(id, token, response)
  rescue
    _ -> {:error, :interaction_ack_uncertain}
  catch
    _, _ -> {:error, :interaction_ack_uncertain}
  end

  defp safe_respond(_, _, _, _), do: {:error, :interaction_token_unavailable}
  defp field(map, key), do: Map.get(map, key, Map.get(map, Atom.to_string(key)))

  defp now,
    do:
      Application.get_env(:web_app, :discord_interaction_clock, fn ->
        System.system_time(:millisecond)
      end).()
end
