defmodule WebApp.Channels.Discord.Threads do
  @moduledoc false

  def fetch_channel(connection, id) do
    if snowflake?(id),
      do: channel_response(http(connection, :get, "/channels/#{id}", []), id),
      else: {:error, {:rejected, :invalid_destination}}
  end

  defp channel_response({:ok, %{status: 200, body: %{"id" => id} = body}}, id), do: {:ok, body}
  defp channel_response({:ok, %{status: 404}}, _id), do: {:error, :channel_not_found}

  defp channel_response({:ok, %{status: status}}, _id) when status in [401, 403],
    do: {:error, {:rejected, :missing_access_or_permissions}}

  defp channel_response({:ok, %{status: 429, body: %{"retry_after" => delay}}}, _id)
       when is_number(delay) and delay >= 0,
       do: {:error, {:rate_limited, ceil(delay * 1000)}}

  defp channel_response(_response, _id), do: {:error, {:uncertain, :channel_lookup_failed}}

  def ensure_conversation_thread(connection, destination, payload) do
    with :ok <- destination(destination),
         :ok <- parameters(payload) do
      case fetch_channel(connection, payload.external_message_key) do
        {:ok, body} ->
          thread_receipt(body, destination, payload)

        {:error, :channel_not_found} ->
          create_conversation_thread(connection, destination, payload)

        error ->
          error
      end
    else
      {:error, reason} -> {:error, {:rejected, reason}}
    end
  end

  defp destination(destination) do
    cond do
      not snowflake?(destination.channel_key) or not snowflake?(destination.guild_key) ->
        {:error, :invalid_destination}

      destination.thread_key not in [nil, ""] ->
        {:error, :nested_thread}

      true ->
        :ok
    end
  end

  defp parameters(%{external_message_key: id, name: name}) do
    if snowflake?(id) and is_binary(name) and String.length(name) in 1..100,
      do: :ok,
      else: {:error, :invalid_action_parameters}
  end

  defp parameters(_payload), do: {:error, :invalid_action_parameters}

  defp create_conversation_thread(connection, destination, payload) do
    route =
      "/channels/#{destination.channel_key}/messages/#{payload.external_message_key}/threads"

    options = [json: %{name: payload.name, auto_archive_duration: 1440}]

    case http(connection, :post, route, options) do
      {:ok, %{status: status, body: body}} when status in [200, 201] ->
        thread_receipt(body, destination, payload)

      {:ok, %{status: 400}} ->
        # Discord can report an existing message thread after an interrupted create.
        existing_conversation_thread(connection, destination, payload)

      {:ok, response} ->
        mutation_response(response)

      error ->
        error
    end
  end

  defp existing_conversation_thread(connection, destination, payload) do
    case fetch_channel(connection, payload.external_message_key) do
      {:ok, body} -> thread_receipt(body, destination, payload)
      {:error, :channel_not_found} -> {:error, {:rejected, :thread_creation_failed}}
      error -> error
    end
  end

  defp thread_receipt(
         %{"id" => id, "parent_id" => parent, "guild_id" => guild, "type" => 11},
         %{channel_key: parent, guild_key: guild},
         %{external_message_key: id}
       ),
       do: {:ok, %{message_key: id}}

  defp thread_receipt(_body, _destination, _payload),
    do: {:error, {:uncertain, :invalid_thread_receipt}}

  defp mutation_response(%{status: 429, body: %{"retry_after" => delay}})
       when is_number(delay) and delay >= 0,
       do: {:error, {:rate_limited, ceil(delay * 1000)}}

  defp mutation_response(%{status: status}) when status in 400..499,
    do: {:error, {:rejected, :missing_access_or_invalid_request}}

  defp mutation_response(_response), do: {:error, {:uncertain, :invalid_provider_receipt}}

  defp http(connection, method, route, options) do
    case WebApp.Channels.Credentials.fetch(connection) do
      {:ok, token} ->
        transport = Application.get_env(:web_app, :discord_thread_req_options, [])

        options =
          Keyword.merge(
            transport,
            options ++
              [
                method: method,
                url: "https://discord.com/api/v10" <> route,
                headers: [{"authorization", "Bot " <> token}],
                retry: false,
                redirect: false,
                receive_timeout: 15_000,
                max_redirects: 0,
                max_retries: 0,
                decode_body: false,
                compressed: false,
                into: &bounded_body/2
              ]
          )

        case Req.request(options) do
          {:ok, response} -> decode_response(response)
          {:error, _reason} -> {:error, {:uncertain, :transport_failure}}
        end

      _ ->
        {:error, {:rejected, :credential_unavailable}}
    end
  end

  defp bounded_body({:data, data}, {request, response}) do
    body = (response.body || "") <> data

    if byte_size(body) <= 2_000_000,
      do: {:cont, {request, %{response | body: body}}},
      else: {:halt, {request, %{response | status: 413, body: ""}}}
  end

  defp decode_response(response) do
    case Jason.decode(response.body || "") do
      {:ok, body} -> {:ok, %{response | body: body}}
      _ -> {:error, {:uncertain, :invalid_provider_response}}
    end
  end

  defp snowflake?(value) when is_binary(value), do: Regex.match?(~r/\A[0-9]{1,20}\z/, value)
  defp snowflake?(_value), do: false
end
