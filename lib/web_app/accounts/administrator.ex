defmodule WebApp.Accounts.Administrator do
  use Ecto.Schema

  @primary_key {:id, :integer, autogenerate: false}
  @derive {Inspect, except: [:password_hash, :password_salt]}
  schema "administrators" do
    field(:email, :string)
    field(:password_hash, :binary, redact: true)
    field(:password_salt, :binary, redact: true)
    timestamps(type: :utc_datetime)
  end
end
