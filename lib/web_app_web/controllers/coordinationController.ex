defmodule WebAppWeb.CoordinationController do
  use WebAppWeb, :controller

  alias WebApp.Coordination

  plug :source_session

  def agents(conn, _params),
    do: respond(conn, Coordination.list_bots(conn.assigns.source_session_id))

  def coordinate(conn, params),
    do: respond(conn, Coordination.coordinate(conn.assigns.source_session_id, params))

  def status(conn, params),
    do: respond(conn, Coordination.status(conn.assigns.source_session_id, params))

  def threads(conn, _params),
    do: respond(conn, Coordination.list_threads(conn.assigns.source_session_id))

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
