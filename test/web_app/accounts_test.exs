defmodule WebApp.AccountsTest do
  use ExUnit.Case, async: false

  import WebApp.AccountsFixtures
  alias WebApp.Accounts
  alias WebApp.Accounts.{Administrator, Token}
  alias WebApp.Data.Repo

  test "password verification, singleton registration, and invalid credentials" do
    administrator = administrator_fixture()

    assert Accounts.authenticate(administrator.email, administrator_password()).id ==
             administrator.id

    refute Accounts.authenticate(administrator.email, "incorrect")
    refute Accounts.authenticate("nobody@example.com", administrator_password())

    assert {:error, :registration_closed} =
             Accounts.register_administrator(%{
               email: "other@example.com",
               password: administrator_password(),
               password_confirmation: administrator_password()
             })

    assert Repo.aggregate(Administrator, :count) == 1
  end

  test "session credentials are hashed, expire, and can be revoked" do
    {:ok, raw, token} = Accounts.create_session(administrator_fixture())
    assert Accounts.session_scope(raw).administrator.id == 1
    assert Repo.get!(Token, token.id).token_hash != raw
    refute Accounts.api_scope(raw)
    assert Accounts.session_active?(token.id)
    token |> Ecto.Changeset.change(expires_at: ~U[2000-01-01 00:00:00Z]) |> Repo.update!()
    refute Accounts.session_scope(raw)
    refute Accounts.session_active?(token.id)
    Accounts.delete_session(raw)
    refute Repo.get(Token, token.id)
  end

  test "API tokens have explicit scopes, are hashed, and revoke immediately" do
    scope = scope_fixture()
    assert {:error, :invalid_scopes} = Accounts.create_api_token(scope, "bad", ["secrets:read"])
    assert {:error, :invalid_scopes} = Accounts.create_api_token(scope, "bad", [])
    assert {:error, :invalid_scopes} = Accounts.create_api_token(scope, "bad", "sessions:write")
    assert {:error, :invalid_name} = Accounts.create_api_token(scope, " ", ["sessions:write"])
    {:ok, raw, token} = Accounts.create_api_token(scope, "worker", ["sessions:write"])
    assert Accounts.api_scope(raw).scopes == ["sessions:write"]
    assert Repo.get!(Token, token.id).token_hash != raw
    refute Accounts.session_scope(raw)
    assert Enum.any?(Accounts.list_api_tokens(scope), &(&1.id == token.id))
    assert :ok = Accounts.revoke_api_token(scope, token.id)
    refute Accounts.api_scope(raw)
  end
end
