defmodule WebAppWeb.Auth do
  import Plug.Conn
  import Phoenix.Controller

  alias WebApp.Accounts

  def fetch_current_scope(conn, _options) do
    assign(conn, :current_scope, Accounts.session_scope(get_session(conn, :administrator_token)))
  end

  def require_administrator(conn, _options) do
    if conn.assigns.current_scope do
      conn
    else
      conn |> redirect(to: "/login") |> halt()
    end
  end

  def require_api_access(conn, resource) do
    case bearer_scope(conn) do
      nil -> reject_api(conn, 401, "unauthorized")
      %Accounts.Scope{} = scope -> assign(conn, :current_scope, scope)
      scope when resource == :automations -> assign(conn, :current_scope, scope)
      _scope -> reject_api(conn, 403, "insufficient_scope")
    end
  end

  def require_api_scope(conn, required) do
    case bearer_scope(conn) do
      nil ->
        reject_api(conn, 401, "unauthorized")

      %{scopes: scopes} = scope ->
        if required in scopes,
          do: assign(conn, :current_scope, scope),
          else: reject_api(conn, 403, "insufficient_scope")

      _scope ->
        reject_api(conn, 403, "insufficient_scope")
    end
  end

  def log_in(conn, administrator) do
    Accounts.delete_session(get_session(conn, :administrator_token))
    {:ok, token, _record} = Accounts.create_session(administrator)

    conn
    |> renew_session()
    |> put_session(:administrator_token, token)
    |> put_session(:live_socket_id, live_socket_id(token))
    |> redirect(to: "/")
  end

  def log_out(conn) do
    token = get_session(conn, :administrator_token)
    Accounts.delete_session(token)

    if token do
      WebAppWeb.Endpoint.broadcast(live_socket_id(token), "disconnect", %{})
    end

    conn |> renew_session() |> redirect(to: "/login")
  end

  def on_mount(:require_administrator, _params, session, socket) do
    scope = Accounts.session_scope(session["administrator_token"])

    if scope do
      socket = Phoenix.Component.assign(socket, :current_scope, scope)

      socket =
        socket
        |> Phoenix.LiveView.attach_hook(:verify_administrator, :handle_event, &verify_event/3)
        |> Phoenix.LiveView.attach_hook(
          :verify_administrator_params,
          :handle_params,
          &verify_event/3
        )
        |> Phoenix.LiveView.attach_hook(:verify_administrator_info, :handle_info, &verify_info/2)

      {:cont, socket}
    else
      {:halt, Phoenix.LiveView.redirect(socket, to: "/login")}
    end
  end

  def live_socket_id(token),
    do: "administrator:#{Base.url_encode64(:crypto.hash(:sha256, token), padding: false)}"

  defp verify_info(_message, socket), do: verify_event(nil, nil, socket)

  defp verify_event(_event, _params, socket) do
    if Accounts.session_active?(socket.assigns.current_scope.token_id) do
      {:cont, socket}
    else
      {:halt, Phoenix.LiveView.redirect(socket, to: "/login")}
    end
  end

  defp bearer_scope(conn) do
    case get_req_header(conn, "authorization") do
      ["Bearer " <> token] -> Accounts.api_scope(token) || WebApp.Bridge.scope(token)
      _headers -> nil
    end
  end

  defp reject_api(conn, status, error) do
    conn |> put_status(status) |> json(%{error: error}) |> halt()
  end

  defp renew_session(conn) do
    delete_csrf_token()
    conn |> configure_session(renew: true) |> clear_session()
  end
end
