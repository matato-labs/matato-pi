defmodule WebAppWeb.RegistrationTest do
  use WebAppWeb.ConnCase, async: false

  import WebApp.AccountsFixtures
  alias WebApp.Accounts
  alias WebApp.Accounts.{Administrator, Token}
  alias WebApp.Data.Repo

  setup do
    Repo.delete_all(Token)
    Repo.delete_all(Administrator)
    on_exit(fn -> administrator_fixture() end)
    :ok
  end

  test "login links to sign-up before setup and sign-up links back" do
    login = build_conn() |> get("/login") |> document(200)
    assert exists?(login, "#signup-link[href='/signup']")
    signup = build_conn() |> get("/signup") |> document(200)
    assert exists?(signup, "#signup-form[action='/signup'] input[name='_csrf_token']")
    assert exists?(signup, "#login-link[href='/login']")
    assert exists?(signup, "input[autocomplete='new-password']")
  end

  test "sign-up creates one administrator and establishes a renewed browser session" do
    conn = build_conn() |> init_test_session(%{untrusted: "discard"})
    conn = post(conn, "/signup", administrator: attributes())
    assert redirected_to(conn) == "/"
    assert conn.private.plug_session_info == :renew
    refute get_session(conn, :untrusted)
    scope = Accounts.session_scope(get_session(conn, :administrator_token))
    assert scope.administrator.email == "owner@example.com"
    assert Accounts.authenticate("owner@example.com", administrator_password()).id == 1
    assert Repo.aggregate(Administrator, :count) == 1
    assert conn |> recycle() |> get("/settings") |> html_response(200)
  end

  test "invalid input shows field errors, retains email, and clears password fields" do
    conn = post(build_conn(), "/signup", administrator: attributes(%{password: "short"}))
    doc = document(conn, 422)
    assert exists?(doc, "#signup-errors[role='alert']")
    assert exists?(doc, "#administrator_email[value='owner@example.com']")
    assert exists?(doc, "#administrator_password[value='']")
    assert exists?(doc, "#administrator_password_confirmation[value='']")
    refute get_session(conn, :administrator_token)
    refute Repo.exists?(Administrator)
  end

  test "registration validates missing, malformed, oversized, and mismatched values" do
    for invalid <- [
          %{},
          attributes(%{email: "not-an-email"}),
          attributes(%{email: String.duplicate("a", 255) <> "@example.com"}),
          attributes(%{password: String.duplicate("a", 1025)}),
          attributes(%{password: "😀😀😀", password_confirmation: "😀😀😀"}),
          attributes(%{password_confirmation: "different-password"}),
          attributes(%{password_confirmation: ""}),
          attributes(%{password: %{unexpected: "value"}})
        ] do
      assert {:error, %Ecto.Changeset{valid?: false}} = Accounts.register_administrator(invalid)
    end

    refute Repo.exists?(Administrator)

    assert {:ok, administrator} =
             Accounts.register_administrator(attributes(%{email: " owner@example.com "}))

    assert administrator.email == "owner@example.com"
    refute inspect(administrator) =~ administrator_password()
  end

  test "registration rejects seven characters and accepts eight" do
    assert {:error, %Ecto.Changeset{errors: errors}} =
             Accounts.register_administrator(
               attributes(%{password: "abcdefg", password_confirmation: "abcdefg"})
             )

    assert {:password, {_, validation}} = List.keyfind(errors, :password, 0)
    assert validation[:kind] == :min
    assert validation[:count] == 8

    assert {:ok, administrator} =
             Accounts.register_administrator(
               attributes(%{password: "abcdefgh", password_confirmation: "abcdefgh"})
             )

    assert Accounts.authenticate(administrator.email, "abcdefgh").id == administrator.id
  end

  test "existing administrator closes sign-up without changing the account" do
    administrator = administrator_fixture()
    assert build_conn() |> get("/signup") |> redirected_to() == "/login"
    login = build_conn() |> get("/login") |> document(200)
    refute exists?(login, "#signup-link")
    conn = post(build_conn(), "/signup", administrator: attributes())
    assert redirected_to(conn) == "/login"
    refute get_session(conn, :administrator_token)
    assert Repo.get!(Administrator, 1).email == administrator.email
    assert Repo.aggregate(Administrator, :count) == 1
  end

  test "concurrent first registrations cannot create a second administrator" do
    results =
      ["first@example.com", "second@example.com"]
      |> Task.async_stream(&Accounts.register_administrator(attributes(%{email: &1})))
      |> Enum.map(fn {:ok, result} -> result end)

    assert Enum.count(results, &match?({:ok, _}, &1)) == 1
    assert Enum.count(results, &match?({:error, _}, &1)) == 1
    assert Repo.aggregate(Administrator, :count) == 1
  end

  test "a registration validated before setup loses the primary-key race safely" do
    pending = Accounts.registration_changeset(attributes(%{email: "late@example.com"}))
    assert pending.valid?
    {:ok, winner} = Accounts.register_administrator(attributes())

    assert {:error, changeset} =
             pending
             |> Ecto.Changeset.change(
               password_hash: winner.password_hash,
               password_salt: winner.password_salt
             )
             |> Repo.insert()

    assert changeset.errors[:id]
    assert Repo.get!(Administrator, 1).email == winner.email
    assert Repo.aggregate(Administrator, :count) == 1
  end

  test "sign-up requires CSRF protection and rejects malformed request shapes" do
    assert_error_sent 403, fn ->
      build_conn()
      |> put_private(:plug_skip_csrf_protection, false)
      |> post("/signup", administrator: attributes())
    end

    assert build_conn() |> post("/signup", administrator: "invalid") |> response(400)
    refute Repo.exists?(Administrator)
  end

  test "signed-in users go to the application instead of the login page" do
    assert build_conn() |> log_in_administrator() |> get("/login") |> redirected_to() == "/"
  end

  defp attributes(overrides \\ %{}) do
    Map.merge(
      %{
        email: "owner@example.com",
        password: administrator_password(),
        password_confirmation: administrator_password()
      },
      overrides
    )
  end

  defp document(conn, status), do: conn |> html_response(status) |> LazyHTML.from_fragment()
  defp exists?(document, selector), do: document |> LazyHTML.query(selector) |> Enum.any?()
end
