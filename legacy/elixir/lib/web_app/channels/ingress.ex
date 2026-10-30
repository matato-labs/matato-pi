defmodule WebApp.Channels.Ingress do
  @moduledoc false
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, Credentials, Event, Worker}
  alias WebApp.Channels.Discord.Conversations
  alias WebApp.Data.Repo

  def receive(id, epoch, event) do
    with %Connection{} = c <- Repo.get(Connection, id),
         true <- current?(c, epoch, event),
         {:ok, event} <- Conversations.prepare(c, event) do
      Worker.run(fn -> admit(id, epoch, event) end)
    else
      {:error, _} = error -> error
      _ -> {:error, :forbidden_or_stale}
    end
  end

  defp admit(id, epoch, event) do
    c = Repo.get(Connection, id)

    if c && current?(c, epoch, event) &&
         event.kind in ["message", "interaction", "reaction", "edit", "delete"] do
      Repo.transaction(fn -> insert(c, event) end)
    else
      {:error, :forbidden_or_stale}
    end
  end

  defp current?(c, epoch, event),
    do:
      c.state == "connected" and c.enabled and c.epoch == epoch and Credentials.matches?(c) and
        event.actor_key in c.allowed_sender_ids and
        not (c.provider == "discord" and event.actor_key == c.bot_id)

  defp insert(c, event) do
    case existing_event(c, event) do
      nil ->
        payload = event |> Jason.encode!() |> Jason.decode!()
        b = resolve_binding(c, payload)

        admitted =
          Repo.insert!(%Event{
            connection_id: c.id,
            connection_epoch: c.epoch,
            binding_id: b.id,
            binding_epoch: b.epoch,
            event_key: event.event_key,
            payload: payload
          })

        Conversations.enqueue(c, b, admitted)
        if event[:cursor], do: Channels.update(c, %{cursor: event.cursor})
        admitted

      existing ->
        existing
    end
  end

  defp existing_event(c, event) do
    Repo.get_by(Event, connection_id: c.id, event_key: event.event_key) ||
      legacy_message(c, event)
  end

  # Older Discord events used a content hash instead of the provider message ID.
  defp legacy_message(%{provider: "discord"} = c, %{kind: "message", external_message_key: key}) do
    Repo.one(
      from(e in Event,
        where: e.connection_id == ^c.id,
        where: fragment("json_extract(?, '$.kind')", e.payload) == "message",
        where:
          fragment("json_extract(?, '$.external_message_key')", e.payload) ==
            ^key,
        order_by: e.id,
        limit: 1
      )
    )
  end

  defp legacy_message(_connection, _event), do: nil

  def resolve_binding(c, payload) do
    scope =
      if c.provider == "discord" and payload["guild_key"] not in [nil, ""] and
           payload["thread_key"] not in [nil, ""],
         do: "thread",
         else: payload["actor_key"]

    route = [
      connection_id: c.id,
      channel_key: payload["channel_key"],
      guild_key: payload["guild_key"] || "",
      thread_key: payload["thread_key"] || "",
      scope_key: scope
    ]

    Repo.get_by(Binding, route ++ [state: "active"]) || Repo.insert!(struct(Binding, route))
  end
end
