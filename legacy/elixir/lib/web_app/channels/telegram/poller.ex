defmodule WebApp.Channels.Telegram.Poller do
  use GenServer, restart: :transient
  alias WebApp.Channels
  alias WebApp.Channels.Telegram.Client

  def start_link(connection), do: GenServer.start_link(__MODULE__, connection)
  @impl true
  def init(c) do
    send(self(), :poll)
    {:ok, %{connection: c, offset: parse_cursor(c.cursor)}}
  end

  @impl true
  def handle_info(:poll, state) do
    c = Channels.status(state.connection.id)

    if c && c.enabled && c.state == "connected" && c.epoch == state.connection.epoch do
      {offset, delay} = poll(c, state.offset)
      Process.send_after(self(), :poll, delay)
      {:noreply, %{state | offset: offset}}
    else
      {:stop, :normal, state}
    end
  end

  defp poll(c, offset) do
    case Client.updates(c, offset) do
      {:ok, updates} when is_list(updates) ->
        {advance(c, updates, offset), 1_000}

      {:error, {:rate_limited, ms}} ->
        {offset, ms}

      _ ->
        {offset, 5_000}
    end
  end

  defp advance(connection, updates, offset) do
    updates
    |> Enum.sort_by(& &1["update_id"])
    |> Enum.reduce_while(offset, fn update, cursor ->
      case admit_update(connection, update) do
        :ok -> {:cont, max(cursor, update["update_id"] + 1)}
        {:error, _reason} -> {:halt, cursor}
      end
    end)
  end

  defp admit_update(c, update) do
    case normalize(update) do
      {:ok, event} -> admit_event(c, event, update)
      {:error, _unsupported} -> :ok
    end
  end

  defp admit_event(c, event, update) do
    ingress = Application.get_env(:web_app, :telegram_ingress, Channels)

    case ingress.receive_event(c.id, c.epoch, event) do
      {:ok, admitted} ->
        acknowledge(c, event, update, admitted)
        :ok

      {:error, :forbidden_or_stale} ->
        :ok

      {:error, _reason} = error ->
        error
    end
  end

  defp acknowledge(c, event, %{"callback_query" => %{"id" => token}}, %{state: "pending"}) do
    route = Map.merge(event, %{connection_id: c.id, connection_epoch: c.epoch})

    answer =
      if event.text in ["/help", "/status"],
        do: "Request accepted. See the conversation for details.",
        else: "Unsupported action."

    Channels.answer_interaction(token, route, answer)
  end

  defp acknowledge(_c, _event, _update, _admitted), do: :ok

  def normalize(%{"update_id" => id, "message" => message}) when is_integer(id) and id >= 0,
    do: message_event(id, message, "message")

  def normalize(%{"update_id" => id, "edited_message" => message})
      when is_integer(id) and id >= 0,
      do: message_event(id, message, "edit")

  def normalize(%{"update_id" => id, "channel_post" => message}) when is_integer(id) and id >= 0,
    do: channel_event(id, message, "message")

  def normalize(%{"update_id" => id, "edited_channel_post" => message})
      when is_integer(id) and id >= 0,
      do: channel_event(id, message, "edit")

  def normalize(%{
        "update_id" => id,
        "callback_query" => %{"from" => actor, "message" => message} = query
      })
      when is_integer(id) and id >= 0 do
    message_event(
      id,
      Map.merge(message, %{"from" => actor, "text" => query["data"] || ""}),
      "interaction"
    )
  end

  def normalize(_update), do: {:error, :unsupported_update}

  defp channel_event(id, %{"sender_chat" => %{"id" => sender}} = message, kind),
    do: message_event(id, Map.put(message, "from", %{"id" => sender}), kind)

  defp channel_event(id, message, kind), do: message_event(id, message, kind)

  defp message_event(
         id,
         %{"from" => %{"id" => actor}, "chat" => %{"id" => chat}, "message_id" => message_id} =
           message,
         kind
       )
       when is_integer(actor) and is_integer(chat) and is_integer(message_id) do
    # Captions and forwarded identities never become trusted sender identities.
    {:ok,
     %{
       event_key: "telegram:#{id}",
       kind: kind,
       channel_key: to_string(chat),
       guild_key: "",
       thread_key: to_string(message["message_thread_id"] || ""),
       actor_key: to_string(actor),
       external_message_key: to_string(message_id),
       text: message["text"] || message["caption"] || "",
       metadata: WebApp.Channels.Telegram.Media.metadata(message),
       cursor: to_string(id + 1)
     }}
  end

  defp message_event(_id, _message, _kind), do: {:error, :unsupported_sender}
  defp parse_cursor(nil), do: 0

  defp parse_cursor(cursor) do
    case Integer.parse(cursor) do
      {n, ""} -> n
      _ -> 0
    end
  end
end
