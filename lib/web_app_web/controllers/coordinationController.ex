defmodule WebAppWeb.CoordinationController do
  use WebAppWeb, :controller

  alias WebApp.Coordination

  def agents(conn, _params),
    do: respond(conn, Coordination.list_bots(conn.assigns.peer_session_id))

  def coordinate(conn, params),
    do: respond(conn, Coordination.coordinate(conn.assigns.peer_session_id, params))

  def status(conn, params),
    do: respond(conn, Coordination.status(conn.assigns.peer_session_id, params))

  def threads(conn, _params),
    do: respond(conn, Coordination.list_threads(conn.assigns.peer_session_id))

  defp respond(conn, {:ok, result}), do: json(conn, result)

  defp respond(conn, {:error, reason}),
    do: conn |> put_status(:unprocessable_entity) |> json(%{error: reason})
end
