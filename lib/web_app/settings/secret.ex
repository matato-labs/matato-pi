defmodule WebApp.Settings.Secret do
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key {:key, :string, autogenerate: false}
  schema "secrets" do
    field(:ciphertext, :binary, redact: true)
    field(:key_version, :string)
    field(:value, :string, virtual: true, redact: true)
    timestamps(type: :utc_datetime_usec)
  end

  def changeset(attributes) do
    %__MODULE__{}
    |> cast(attributes, [:key, :value], empty_values: [])
    |> validate_required([:key, :value])
    |> validate_format(:key, ~r/\A[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*\z/)
    |> validate_length(:key, max: 160)
    |> validate_length(:value, min: 1, max: 16_384)
  end
end
