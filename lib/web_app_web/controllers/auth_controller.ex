defmodule WebAppWeb.AuthController do
  use WebAppWeb, :controller

  alias WebApp.Accounts
  alias WebAppWeb.Auth

  def create(conn, %{"administrator" => %{"email" => email, "password" => password}}) do
    if Accounts.allow_login?() do
      case Accounts.authenticate(email, password) do
        nil -> conn |> put_flash(:error, "Invalid email or password") |> redirect(to: "/login")
        administrator -> Auth.log_in(conn, administrator)
      end
    else
      conn
      |> put_resp_header("retry-after", "60")
      |> send_resp(:too_many_requests, "Too many sign-in attempts. Try again in a minute.")
    end
  end

  def create(conn, _params), do: send_resp(conn, :bad_request, "Invalid sign-in request")

  def delete(conn, _params), do: Auth.log_out(conn)
end
