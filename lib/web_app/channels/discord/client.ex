defmodule WebApp.Channels.Discord.Client do
  @moduledoc "Discord v10 REST mutations. Never automatically retries ambiguous sends."
  alias WebApp.Channels.Media

  def send(connection, destination, operation, payload) do
    with {:ok, method, route, options} <- request(destination, operation, payload),
         {:ok, token} <- WebApp.Channels.Credentials.fetch(connection) do
      transport = Application.get_env(:web_app, :discord_req_options, [])

      options =
        Keyword.merge(
          transport,
          options ++
            [
              method: method,
              url: "https://discord.com/api/v10" <> route,
              retry: false,
              redirect: false,
              receive_timeout: 15_000,
              headers: [{"authorization", "Bot " <> token}]
            ]
        )

      options |> Req.request() |> response(payload)
    else
      {:error, {:rejected, _}} = error -> error
      {:error, _} -> {:error, {:rejected, :credential_unavailable}}
    end
  end

  defp request(destination, operation, payload) do
    channel = Map.get(destination, :thread_key)
    channel = if channel in [nil, ""], do: destination.channel_key, else: channel

    if snowflake?(channel) do
      build("/channels/#{channel}/messages", operation, payload)
    else
      {:error, {:rejected, :invalid_destination}}
    end
  end

  defp build(route, "send", %{text: text}) when is_binary(text) and byte_size(text) > 0 do
    if String.length(text) <= 2000 do
      {:ok, :post, route, [json: %{content: text, allowed_mentions: %{parse: []}}]}
    else
      {:error, {:rejected, :message_too_long}}
    end
  end

  defp build(route, "edit", %{text: text, external_message_key: id}) when is_binary(text) do
    if snowflake?(id) and String.length(text) <= 2000 do
      {:ok, :patch, route <> "/#{id}", [json: %{content: text, allowed_mentions: %{parse: []}}]}
    else
      {:error, {:rejected, :invalid_message}}
    end
  end

  defp build(route, operation, %{emoji: emoji, external_message_key: id})
       when operation in ["reaction_add", "reaction_remove"] and is_binary(emoji) do
    if snowflake?(id) and byte_size(emoji) in 1..128 do
      method = if operation == "reaction_add", do: :put, else: :delete
      {:ok, method, route <> "/#{id}/reactions/" <> URI.encode_www_form(emoji) <> "/@me", []}
    else
      {:error, {:rejected, :invalid_reaction}}
    end
  end

  defp build(route, "upload", %{artifact: artifact} = payload) do
    case Media.read(artifact) do
      {:ok, data, info} ->
        text = Map.get(payload, :text, "")

        if is_binary(text) and String.length(text) <= 2000 do
          json =
            Jason.encode!(%{
              content: text,
              allowed_mentions: %{parse: []},
              attachments: [%{id: 0, filename: info.filename}]
            })

          {:ok, :post, route,
           [
             form_multipart: [
               {"payload_json", json},
               {"files[0]", {data, filename: info.filename, content_type: info.content_type}}
             ]
           ]}
        else
          {:error, {:rejected, :message_too_long}}
        end

      _ ->
        {:error, {:rejected, :invalid_artifact}}
    end
  end

  defp build(_, _, _), do: {:error, {:rejected, :unsupported_operation}}

  defp response({:ok, %{status: status, body: body}}, payload) when status in 200..299 do
    case body do
      %{"id" => id} when is_binary(id) -> {:ok, %{message_key: id}}
      _ when status == 204 -> {:ok, %{message_key: Map.get(payload, :external_message_key, "")}}
      _ -> {:error, {:uncertain, :invalid_provider_receipt}}
    end
  end

  defp response({:ok, %{status: 429, body: %{"retry_after" => delay}}}, _)
       when is_number(delay) and delay >= 0 do
    {:error, {:rate_limited, ceil(delay * 1000)}}
  end

  defp response({:ok, %{status: status}}, _) when status in [401, 403] do
    reason = if status == 401, do: :invalid_bot_token, else: :missing_access_or_permissions
    {:error, {:rejected, reason}}
  end

  defp response({:ok, %{status: status}}, _) when status in 400..499,
    do: {:error, {:rejected, {:http_status, status}}}

  defp response({:ok, %{status: status}}, _), do: {:error, {:uncertain, {:http_status, status}}}
  defp response({:error, _}, _), do: {:error, {:uncertain, :transport_failure}}

  defp snowflake?(value) when is_binary(value), do: Regex.match?(~r/\A[0-9]{1,20}\z/, value)
  defp snowflake?(_), do: false
end
