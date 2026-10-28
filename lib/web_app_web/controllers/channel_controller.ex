defmodule WebAppWeb.ChannelController do
  use WebAppWeb, :controller

  alias WebApp.{Channels, Sessions}
  import WebAppWeb.Auth, only: [require_bridge_access: 2]

  plug :source_context when action in [:status, :perform]
  plug :require_bridge_access when action in [:destinations, :send_message, :message_status]

  def destinations(conn, params) when map_size(params) == 0,
    do: json(conn, %{destinations: Channels.message_destinations()})

  def destinations(conn, _params), do: reject(conn, "unsupported_destination_options")

  def send_message(
        conn,
        %{"destination" => destination, "text" => text, "request_key" => key} = params
      )
      when map_size(params) == 3 and is_map(destination) and is_binary(text) and
             is_binary(key) and byte_size(key) in 1..200 do
    if valid_destination?(destination) and valid_message_text?(text) do
      respond(conn, Channels.send_message(conn.assigns.message_caller, key, destination, text))
    else
      reject(conn, "invalid_message")
    end
  end

  def send_message(conn, _params), do: reject(conn, "invalid_message")

  def message_status(conn, %{"id" => id} = params) when map_size(params) == 1 and is_binary(id) do
    case Integer.parse(id) do
      {id, ""} when id > 0 ->
        respond(conn, Channels.message_status(conn.assigns.message_caller, id))

      _ ->
        reject(conn, "delivery_not_found")
    end
  end

  def message_status(conn, _params), do: reject(conn, "unsupported_status_options")

  defp valid_destination?(%{"connection_id" => id, "channel_key" => channel} = destination)
       when is_integer(id) and id > 0 and is_binary(channel) and byte_size(channel) in 1..200 do
    Enum.all?(destination, fn
      {"connection_id", _} ->
        true

      {"channel_key", _} ->
        true

      {key, value} ->
        key in ["thread_key", "guild_key"] and is_binary(value) and byte_size(value) <= 200
    end)
  end

  defp valid_destination?(_destination), do: false

  defp valid_message_text?(text), do: byte_size(text) <= 16_000 and String.trim(text) != ""

  def status(conn, params) when map_size(params) == 0,
    do:
      respond(
        conn,
        Channels.perform_action(conn.assigns.channel_context, %{"action" => "status"})
      )

  def status(conn, %{"id" => id} = params) when map_size(params) == 1 and is_binary(id) do
    with {id, ""} when id > 0 <- Integer.parse(id),
         {:ok, %{binding_id: binding, epoch: epoch}} <-
           Channels.perform_action(conn.assigns.channel_context, %{"action" => "status"}),
         %{binding_id: ^binding, binding_epoch: ^epoch} = delivery <- Channels.delivery_status(id) do
      respond(conn, {:ok, Map.take(delivery, [:id, :binding_id, :state])})
    else
      _ -> reject(conn, "delivery_not_found")
    end
  end

  def status(conn, _params), do: reject(conn, "unsupported_status_options")

  def perform(conn, params) do
    if valid_action?(params) do
      respond(conn, Channels.perform_action(conn.assigns.channel_context, params))
    else
      reject(conn, "unsupported_action_or_options")
    end
  end

  @action_fields %{
    "send" => ~w(text),
    "list_guilds" => [],
    "server_info" => [],
    "list_channels" => [],
    "channel_info" => [],
    "list_roles" => [],
    "member_info" => ~w(member_id),
    "search_members" => ~w(query limit),
    "fetch_messages" => ~w(limit before),
    "list_pins" => [],
    "edit" => ~w(external_message_key text),
    "pin" => ~w(external_message_key),
    "unpin" => ~w(external_message_key),
    "delete_message" => ~w(external_message_key),
    "create_thread" => ~w(external_message_key name),
    "add_role" => ~w(member_id role_id),
    "remove_role" => ~w(member_id role_id)
  }

  defp valid_action?(%{"action" => action} = params) do
    case Map.fetch(@action_fields, action) do
      {:ok, fields} ->
        Enum.all?(params, fn
          {"action", _value} -> true
          {"request_key", value} -> is_binary(value) and byte_size(value) in 1..200
          {"limit", value} -> "limit" in fields and is_integer(value) and value in 1..50
          {key, value} -> key in fields and is_binary(value) and byte_size(value) in 1..16_000
        end) and Enum.all?(fields -- ~w(limit before), &Map.has_key?(params, &1))

      :error ->
        false
    end
  end

  defp valid_action?(_params), do: false

  defp source_context(conn, _options) do
    with %{session_id: id, execution_identity: identity} when is_binary(id) and id != "" <-
           conn.assigns.current_scope,
         [^id] <- get_req_header(conn, "x-pi-bot-session"),
         {:ok, %{agent_id: ^identity, generation: generation}} when is_binary(generation) <-
           Sessions.peer_context(id) do
      assign(conn, :channel_context, %{session_id: id, agent_id: identity, generation: generation})
    else
      _ -> conn |> put_status(:forbidden) |> json(%{error: "invalid_session_context"}) |> halt()
    end
  end

  defp respond(conn, {:ok, %{purpose: "explicit"} = delivery}),
    do: json(conn, Map.take(delivery, [:id, :state]))

  # Routes are discoverable, but provider credentials never cross the model boundary.
  defp respond(conn, {:ok, result}),
    do:
      json(
        conn,
        Map.take(result, [
          :id,
          :binding_id,
          :epoch,
          :actions,
          :state,
          :action,
          :data,
          :destination
        ])
      )

  defp respond(conn, {:error, reason})
       when reason in [
              :unsupported_action,
              :unbound_session,
              :forbidden_or_stale,
              :inactive_binding
            ],
       do: reject(conn, Atom.to_string(reason))

  defp respond(conn, {:error, :idempotency_conflict}),
    do: conn |> put_status(:conflict) |> json(%{error: "idempotency_conflict"})

  defp respond(conn, {:error, _reason}), do: reject(conn, "channel_action_rejected")

  defp reject(conn, reason),
    do: conn |> put_status(:unprocessable_entity) |> json(%{error: reason})
end
