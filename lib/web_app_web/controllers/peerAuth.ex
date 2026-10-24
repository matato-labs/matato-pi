defmodule WebAppWeb.PeerAuth do
  @moduledoc "Authenticate managed Pi callers without trusting sender fields in model input."
  import Plug.Conn

  alias WebApp.Sessions

  def init(options), do: options

  def call(conn, _options) do
    with [session_id] <- get_req_header(conn, "x-pi-bot-session"),
         ["Bearer " <> token] <- get_req_header(conn, "authorization"),
         :ok <- Sessions.authorize_peer(session_id, token) do
      assign(conn, :peer_session_id, session_id)
    else
      _unauthorized ->
        conn
        |> put_status(:unauthorized)
        |> Phoenix.Controller.json(%{error: "An active managed bot capability is required"})
        |> halt()
    end
  end
end
