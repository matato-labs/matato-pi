defmodule WebAppWeb.AuthController do
  use WebAppWeb, :controller

  alias WebApp.Accounts
  alias WebAppWeb.Auth

  def new(conn, _params), do: render_form(conn, :login)

  def signup(conn, _params) do
    if Accounts.registration_open?(),
      do: render_form(conn, :signup),
      else: redirect(conn, to: "/login")
  end

  def register(conn, %{"administrator" => attributes}) when is_map(attributes) do
    case Accounts.register_administrator(attributes) do
      {:ok, administrator} ->
        Auth.log_in(conn, administrator)

      {:error, :registration_closed} ->
        conn
        |> put_flash(:error, "An administrator account already exists. Sign in to continue.")
        |> redirect(to: "/login")

      {:error, changeset} ->
        conn |> put_status(:unprocessable_entity) |> render_form(:signup, changeset)
    end
  end

  def register(conn, _params), do: send_resp(conn, :bad_request, "Invalid sign-up request")

  def create(conn, %{"administrator" => %{"email" => email, "password" => password}})
      when is_binary(email) and is_binary(password) do
    if Accounts.allow_login?() do
      case Accounts.authenticate(email, password) do
        nil ->
          conn
          |> put_status(:unprocessable_entity)
          |> render_form(:login, %{"email" => email}, "Invalid email or password.")

        administrator ->
          Auth.log_in(conn, administrator)
      end
    else
      conn
      |> put_resp_header("retry-after", "60")
      |> put_status(:too_many_requests)
      |> render_form(:login, %{"email" => email}, "Too many attempts. Try again in a minute.")
    end
  end

  def create(conn, _params), do: send_resp(conn, :bad_request, "Invalid sign-in request")

  def delete(conn, _params), do: Auth.log_out(conn)

  defp render_form(conn, mode, data \\ nil, error \\ nil) do
    if conn.assigns.current_scope do
      redirect(conn, to: "/")
    else
      data = data || if(mode == :signup, do: Accounts.registration_changeset(), else: %{})

      render(conn, :new,
        page_title: if(mode == :signup, do: "Create your account", else: "Sign in"),
        mode: mode,
        form: Phoenix.Component.to_form(data, as: :administrator),
        error: error,
        registration_open?: Accounts.registration_open?()
      )
    end
  end
end
