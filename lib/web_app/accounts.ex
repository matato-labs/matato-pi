defmodule WebApp.Accounts do
  use Boundary,
    top_level?: true,
    deps: [WebApp.Data],
    exports: [Administrator, Scope, Token]

  import Ecto.Query
  alias WebApp.Accounts.{Administrator, Scope, Token}
  alias WebApp.Data.Repo

  @scopes ~w(sessions:write automations:read automations:write)
  @iterations 600_000
  def child_specs, do: [WebApp.Accounts.LoginThrottle]
  def allow_login?, do: WebApp.Accounts.LoginThrottle.allow?()

  def available_scopes, do: @scopes

  def provision_administrator(email, password) do
    salt = :crypto.strong_rand_bytes(32)

    %Administrator{id: 1}
    |> Ecto.Changeset.change(%{email: String.trim(email), password_salt: salt})
    |> Ecto.Changeset.validate_required([:email])
    |> Ecto.Changeset.validate_format(:email, ~r/^[^\s@]+@[^\s@]+$/)
    |> validate_password(password)
    |> Ecto.Changeset.put_change(:password_hash, password_hash(password, salt))
    |> Ecto.Changeset.unique_constraint(:id, name: :administrators_id_index)
    |> Repo.insert()
  end

  def authenticate(email, password)
      when is_binary(email) and is_binary(password) and byte_size(password) <= 1024 do
    administrator = Repo.get(Administrator, 1)
    salt = if administrator, do: administrator.password_salt, else: <<0::256>>
    expected = if administrator, do: administrator.password_hash, else: <<0::256>>
    valid? = Plug.Crypto.secure_compare(password_hash(password, salt), expected)

    if valid? and administrator.email == String.trim(email), do: administrator
  end

  def authenticate(_email, _password), do: nil

  def create_session(%Administrator{} = administrator) do
    expires_at = DateTime.utc_now() |> DateTime.add(30, :day) |> DateTime.truncate(:second)
    insert_token(administrator, %{kind: "session", expires_at: expires_at})
  end

  def create_api_token(%Scope{administrator: administrator}, name, scopes)
      when is_binary(name) and is_list(scopes) do
    name = String.trim(name)

    cond do
      name == "" or String.length(name) > 100 ->
        {:error, :invalid_name}

      scopes == [] or Enum.any?(scopes, &(&1 not in @scopes)) ->
        {:error, :invalid_scopes}

      true ->
        insert_token(administrator, %{kind: "api", name: name, scopes: Enum.uniq(scopes)})
    end
  end

  def create_api_token(%Scope{}, _name, _scopes), do: {:error, :invalid_scopes}

  def session_active?(id) do
    now = DateTime.utc_now()

    Repo.exists?(
      from(t in Token, where: t.id == ^id and t.kind == "session" and t.expires_at > ^now)
    )
  end

  def session_scope(raw), do: scope_for_token(raw, "session")
  def api_scope(raw), do: scope_for_token(raw, "api")

  def list_api_tokens(%Scope{administrator: administrator}) do
    Repo.all(
      from(t in Token,
        where: t.administrator_id == ^administrator.id and t.kind == "api",
        order_by: [desc: t.id]
      )
    )
  end

  def revoke_api_token(%Scope{administrator: administrator}, id) do
    Repo.delete_all(
      from(t in Token,
        where: t.administrator_id == ^administrator.id and t.kind == "api" and t.id == ^id
      )
    )

    :ok
  end

  def delete_session(raw) when is_binary(raw) do
    hash = hash_token(raw)
    Repo.delete_all(from(t in Token, where: t.token_hash == ^hash and t.kind == "session"))
    :ok
  end

  def delete_session(nil), do: :ok

  defp scope_for_token(raw, kind) when is_binary(raw) do
    hash = hash_token(raw)
    now = DateTime.utc_now()

    query =
      from(t in Token,
        join: a in Administrator,
        on: a.id == t.administrator_id,
        where: t.token_hash == ^hash and t.kind == ^kind,
        where: is_nil(t.expires_at) or t.expires_at > ^now,
        select: {a, t}
      )

    case Repo.one(query) do
      {administrator, token} ->
        %Scope{administrator: administrator, token_id: token.id, scopes: token.scopes}

      nil ->
        nil
    end
  end

  defp scope_for_token(nil, _kind), do: nil

  defp insert_token(administrator, attributes) do
    raw = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)

    token =
      struct!(
        Token,
        Map.merge(attributes, %{administrator_id: administrator.id, token_hash: hash_token(raw)})
      )

    case Repo.insert(token) do
      {:ok, token} -> {:ok, raw, token}
      error -> error
    end
  end

  defp hash_token(raw), do: :crypto.hash(:sha256, raw)

  defp password_hash(password, salt),
    do: :crypto.pbkdf2_hmac(:sha256, password, salt, @iterations, 32)

  defp validate_password(changeset, password) do
    if byte_size(password) >= 12 and byte_size(password) <= 1024,
      do: changeset,
      else: Ecto.Changeset.add_error(changeset, :password, "must be between 12 and 1024 bytes")
  end
end
