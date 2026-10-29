defmodule WebApp.Channels.Telegram.Client do
  alias WebApp.Channels.Credentials

  def send(c, destination, "send", %{text: text}) do
    payload = %{chat_id: destination.channel_key, text: text}

    payload =
      if destination.thread_key in [nil, ""],
        do: payload,
        else: Map.put(payload, :message_thread_id, destination.thread_key)

    case request(c, "sendMessage", payload) do
      {:ok, %{"message_id" => id}} -> {:ok, %{message_key: to_string(id)}}
      {:ok, _body} -> {:error, {:uncertain, :invalid_provider_receipt}}
      error -> error
    end
  end

  def send(c, destination, "reaction_set", %{emoji: emoji, external_message_key: id}) do
    case request(c, "setMessageReaction", %{
           chat_id: destination.channel_key,
           message_id: id,
           reaction: [%{type: "emoji", emoji: emoji}]
         }) do
      {:ok, true} -> {:ok, %{message_key: id}}
      {:ok, _body} -> {:error, {:uncertain, :invalid_provider_receipt}}
      error -> error
    end
  end

  def send(_c, _destination, _operation, _payload),
    do: {:error, {:rejected, :unsupported_operation}}

  def updates(c, offset),
    do:
      request(c, "getUpdates", %{
        offset: offset,
        timeout: 10,
        allowed_updates: [
          "message",
          "edited_message",
          "channel_post",
          "edited_channel_post",
          "callback_query"
        ]
      })

  def request(c, method, payload) do
    case Credentials.fetch(c) do
      {:ok, token} ->
        options = Application.get_env(:web_app, :telegram_req_options, [])

        options =
          Keyword.merge(options,
            url: "https://api.telegram.org/bot#{token}/#{method}",
            method: :post,
            json: payload,
            retry: false,
            redirect: false,
            receive_timeout: 15_000
          )

        options |> Req.request() |> response()

      {:error, _reason} ->
        {:error, {:rejected, :secret_unavailable}}
    end
  end

  defp response({:ok, %{status: 429, body: body}}), do: rate_limit(body)
  defp response({:ok, %{status: 408}}), do: {:error, {:uncertain, :provider_timeout}}

  defp response({:ok, %{status: status, body: %{"ok" => true, "result" => result}}})
       when status in 200..299, do: {:ok, result}

  defp response({:ok, %{status: status}}) when status in 400..499,
    do: {:error, {:rejected, {:http_status, status}}}

  defp response({:ok, _response}), do: {:error, {:uncertain, :provider_response}}
  defp response({:error, _error}), do: {:error, {:uncertain, :transport_failure}}

  defp rate_limit(body) do
    seconds = get_in(body, ["parameters", "retry_after"])

    if is_integer(seconds) and seconds > 0,
      do: {:error, {:rate_limited, seconds * 1_000}},
      else: {:error, {:uncertain, :invalid_retry_after}}
  end
end
