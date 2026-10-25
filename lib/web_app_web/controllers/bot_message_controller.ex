defmodule WebAppWeb.BotMessageController do
  use WebAppWeb, :controller

  alias WebApp.BotMessages

  plug :source_session

  def agents(conn, _params),
    do: respond(conn, BotMessages.list_bots(conn.assigns.source_session_id))

  def send_message(conn, params),
    do: respond(conn, BotMessages.send_message(conn.assigns.source_session_id, params))

  def message_status(conn, params),
    do: respond(conn, BotMessages.message_status(conn.assigns.source_session_id, params))

  def threads(conn, _params),
    do: respond(conn, BotMessages.list_threads(conn.assigns.source_session_id))

  defp source_session(conn, _options) do
    case get_req_header(conn, "x-pi-bot-session") do
      [id] when id != "" -> assign(conn, :source_session_id, id)
      _ -> conn |> respond({:error, "A source session ID is required"}) |> halt()
    end
  end

  defp respond(conn, {:ok, result}), do: json(conn, result)

  defp respond(conn, {:error, reason}),
    do: conn |> put_status(:unprocessable_entity) |> json(%{error: reason})
end
