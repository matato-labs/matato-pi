defmodule WebApp.Accounts.Token do
  use Ecto.Schema

  schema "account_tokens" do
    belongs_to(:administrator, WebApp.Accounts.Administrator)
    field(:token_hash, :binary, redact: true)
    field(:kind, :string)
    field(:name, :string)
    field(:scopes, {:array, :string}, default: [])
    field(:expires_at, :utc_datetime)
    timestamps(type: :utc_datetime, updated_at: false)
  end
end
