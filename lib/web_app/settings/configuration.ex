defmodule WebApp.Settings.Configuration do
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key {:id, :id, autogenerate: false}
  schema "settings" do
    field(:model, :string)
    field(:thinking_level, :string, default: "off")
    timestamps(type: :utc_datetime_usec)
  end

  def changeset(configuration, attributes) do
    configuration
    |> cast(attributes, [:model, :thinking_level])
    |> normalize_text()
    |> validate_required([:thinking_level])
    |> validate_length(:model, max: 240)
    |> validate_inclusion(:thinking_level, ~w(off minimal low medium high xhigh max))
  end

  defp normalize_text(changeset) do
    update_change(changeset, :model, fn
      nil -> nil
      value -> if String.trim(value) == "", do: nil, else: String.trim(value)
    end)
  end
end
