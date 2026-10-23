defmodule WebApp.Settings.Configuration do
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key {:id, :id, autogenerate: false}
  schema "settings" do
    field(:provider, :string)
    field(:model, :string)
    field(:thinking_level, :string, default: "off")
  end

  def changeset(configuration, attributes) do
    configuration
    |> cast(attributes, [:provider, :model, :thinking_level])
    |> normalize_text()
    |> validate_required([:thinking_level])
    |> validate_length(:provider, max: 240)
    |> validate_length(:model, max: 240)
    |> validate_inclusion(:thinking_level, ~w(off minimal low medium high xhigh max))
    |> validate_model_pair()
  end

  defp normalize_text(changeset) do
    Enum.reduce([:provider, :model], changeset, fn field, changeset ->
      update_change(changeset, field, fn
        nil -> nil
        value -> if String.trim(value) == "", do: nil, else: String.trim(value)
      end)
    end)
  end

  defp validate_model_pair(changeset) do
    if is_nil(get_field(changeset, :provider)) == is_nil(get_field(changeset, :model)),
      do: changeset,
      else: add_error(changeset, :model, "provider and model must both be set or both be blank")
  end
end
