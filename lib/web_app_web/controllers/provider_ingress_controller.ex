defmodule WebAppWeb.ProviderIngressController do
  use WebAppWeb, :controller

  alias WebApp.{Channels, Settings}

  def telegram(conn, %{"connection_id" => id}) do
    with connection when not is_nil(connection) <- connection(id, "telegram"),
         :ok <- telegram_secret(conn, connection),
         {:ok, event} <- telegram_event(conn.body_params),
         {:ok, _receipt} <- Channels.receive_event(connection.id, connection.epoch, event) do
      acknowledge_telegram(connection, event, conn.body_params)
      json(conn, %{ok: true})
    else
      _ -> reject(conn)
    end
  end

  def discord(conn, %{"connection_id" => id}) do
    with connection when not is_nil(connection) <- connection(id, "discord"),
         :ok <- discord_signature(conn, connection) do
      discord_event(conn, connection, conn.body_params)
    else
      _ -> reject(conn)
    end
  end

  defp connection(id, provider) do
    Enum.find(Channels.list_connections(), fn connection ->
      to_string(connection.id) == id and connection.provider == provider and
        connection.enabled and connection.mode == "webhook"
    end)
  end

  defp telegram_secret(conn, connection) do
    with ref when is_binary(ref) and ref != "" <- connection.config["webhook_secret_ref"],
         {:ok, expected} when is_binary(expected) and expected != "" <- Settings.fetch_secret(ref),
         [actual] <- get_req_header(conn, "x-telegram-bot-api-secret-token"),
         true <- Plug.Crypto.secure_compare(expected, actual) do
      :ok
    else
      _ -> :error
    end
  end

  defp telegram_event(params) do
    with {:ok, %{text: text} = event} <- Channels.normalize_event("telegram", params),
         true <- is_binary(text) and byte_size(text) <= 16_000 do
      {:ok, event}
    else
      _ -> :error
    end
  end

  defp acknowledge_telegram(connection, event, %{"callback_query" => %{"id" => token}})
       when is_binary(token) and byte_size(token) <= 200 do
    route = Map.merge(event, %{connection_id: connection.id, connection_epoch: connection.epoch})

    answer =
      if event.text in ["/help", "/status"], do: "Request accepted.", else: "Unsupported action."

    Channels.answer_interaction(token, route, answer)
  end

  defp acknowledge_telegram(_connection, _event, _params), do: :ok

  defp discord_signature(conn, connection) do
    with [timestamp] <- get_req_header(conn, "x-signature-timestamp"),
         {seconds, ""} <- Integer.parse(timestamp),
         true <- abs(System.system_time(:second) - seconds) <= 300,
         [signature] <- get_req_header(conn, "x-signature-ed25519"),
         {:ok, signature} <- Base.decode16(signature, case: :mixed),
         public_key when is_binary(public_key) <- connection.config["public_key"],
         {:ok, public_key} <- Base.decode16(public_key, case: :mixed),
         body when is_binary(body) <- conn.assigns[:provider_raw_body],
         true <-
           :crypto.verify(:eddsa, :none, timestamp <> body, signature, [public_key, :ed25519]) do
      :ok
    else
      _ -> :error
    end
  rescue
    ArgumentError -> :error
    ErlangError -> :error
  end

  defp discord_event(conn, _connection, %{"type" => 1}), do: json(conn, %{type: 1})

  defp discord_event(
         conn,
         connection,
         %{
           "type" => 2,
           "id" => id,
           "channel_id" => channel,
           "data" => %{"name" => name} = data
         } = params
       )
       when is_binary(id) and is_binary(channel) and is_binary(name) do
    actor = discord_actor(params)
    guild = Map.get(params, "guild_id", "")

    with true <- is_binary(actor) and actor != "" and is_binary(guild),
         true <- Map.get(data, "options", []) == [],
         {:ok, _receipt} <-
           Channels.receive_event(connection.id, connection.epoch, %{
             event_key: "discord:#{id}",
             kind: "interaction",
             channel_key: channel,
             guild_key: guild,
             thread_key: "",
             actor_key: actor,
             external_message_key: id,
             text: "/" <> name,
             metadata: %{}
           }) do
      json(conn, %{type: 4, data: %{content: "Accepted for processing.", flags: 64}})
    else
      _ -> reject(conn)
    end
  end

  defp discord_event(conn, _connection, _params), do: reject(conn)

  defp discord_actor(%{"member" => %{"user" => %{"id" => id}}}), do: id
  defp discord_actor(%{"user" => %{"id" => id}}), do: id
  defp discord_actor(_params), do: nil

  defp reject(conn),
    do: conn |> put_status(:unauthorized) |> json(%{error: "provider_request_rejected"})
end
