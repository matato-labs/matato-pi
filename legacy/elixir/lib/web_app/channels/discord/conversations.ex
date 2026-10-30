defmodule WebApp.Channels.Discord.Conversations do
  @moduledoc false
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Delivery}
  alias WebApp.Channels.Discord.Threads
  alias WebApp.Data.Repo

  # Channel discovery runs in the ingress caller, never in Worker or a transaction.
  def prepare(%{provider: "discord"} = c, %{guild_key: guild, kind: "message"} = event)
      when guild != "" do
    binding =
      Repo.one(
        from(b in Binding,
          where: b.connection_id == ^c.id and b.state == "active" and b.guild_key == ^guild,
          where: b.thread_key == ^event.channel_key and b.scope_key == "thread",
          limit: 1
        )
      )

    cond do
      binding ->
        route(event, {binding.channel_key, binding.thread_key}, false)

      c.bot_id in [nil, ""] or c.bot_id not in mentions(event) ->
        {:error, :mention_required}

      true ->
        discover(c, event)
    end
  end

  def prepare(_connection, event), do: {:ok, event}

  defp mentions(event),
    do: Map.get(event.metadata, :mentions, Map.get(event.metadata, "mentions", []))

  defp discover(c, event) do
    with {:ok, channel} <- Threads.fetch_channel(c, event.channel_key),
         true <- channel["guild_id"] == event.guild_key do
      case channel do
        %{"type" => 0} ->
          route(event, {event.channel_key, event.external_message_key}, true)

        %{"type" => type, "parent_id" => parent} when type in [10, 11, 12] ->
          route(event, {parent, event.channel_key}, false)

        _ ->
          {:error, :unsupported_channel_type}
      end
    else
      false -> {:error, :invalid_provider_channel}
      error -> error
    end
  end

  defp route(event, {parent, thread}, start?) do
    {:ok,
     event
     |> Map.merge(%{channel_key: parent, thread_key: thread})
     |> Map.put(:conversation_start, start?)}
  end

  def enqueue(c, b, %{payload: %{"conversation_start" => true}} = event) do
    source = %{key: "conversation:#{event.id}", purpose: "conversation"}
    # A message-created Discord thread has the triggering message's ID.
    payload = %{"external_message_key" => b.thread_key, "name" => "Conversation #{b.thread_key}"}

    source
    |> Delivery.build(%{b | thread_key: ""}, c, {"create_thread", payload})
    |> Repo.insert!()
  end

  def enqueue(_connection, _binding, _event), do: :ok

  def ready?(%{payload: %{"guild_key" => ""}}), do: true

  def ready?(event) do
    delivery =
      Repo.one(
        from(d in Delivery,
          where: d.binding_id == ^event.binding_id and d.purpose == "conversation",
          order_by: [desc: d.id],
          limit: 1
        )
      )

    case delivery do
      nil ->
        true

      %{parts: [%{state: "sent"}]} ->
        true

      %{state: "cancelled"} ->
        Channels.update(event, %{state: "cancelled", error: "Thread creation cancelled"})
        false

      %{state: "rejected", error: error} ->
        Channels.update(event, %{state: "failed", error: "Thread creation failed: #{error}"})
        false

      _ ->
        false
    end
  end

  def recover(%{purpose: "conversation"}, parts) do
    %{state: "pending", parts: Enum.map(parts, &%{&1 | state: "pending"})}
  end

  def recover(_delivery, parts), do: %{state: "uncertain", parts: parts}
end
