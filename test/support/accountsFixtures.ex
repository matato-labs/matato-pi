defmodule WebApp.AccountsFixtures do
  use Boundary, top_level?: true, deps: [WebApp.Accounts, WebApp.Data], check: [in: false]
  alias WebApp.Accounts
  alias WebApp.Accounts.{Administrator, Scope}
  alias WebApp.Data.Repo

  def administrator_password, do: "test-administrator-password"

  def administrator_fixture do
    Repo.get(Administrator, 1) ||
      case Accounts.register_administrator(%{
             email: "admin@example.com",
             password: administrator_password(),
             password_confirmation: administrator_password()
           }) do
        {:ok, administrator} -> administrator
        {:error, _changeset} -> Repo.get!(Administrator, 1)
      end
  end

  def scope_fixture, do: %Scope{administrator: administrator_fixture()}

  def log_in_administrator(conn) do
    {:ok, raw, _token} = Accounts.create_session(administrator_fixture())

    conn
    |> Phoenix.ConnTest.init_test_session(%{})
    |> Plug.Conn.put_session(:administrator_token, raw)
  end

  def api_conn(conn, scopes \\ Accounts.available_scopes()) do
    {:ok, raw, _token} = Accounts.create_api_token(scope_fixture(), "test", scopes)
    Plug.Conn.put_req_header(conn, "authorization", "Bearer #{raw}")
  end
end
