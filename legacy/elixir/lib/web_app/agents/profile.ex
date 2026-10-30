defmodule WebApp.Agents.Profile do
  use Ecto.Schema
  import Ecto.Changeset

  schema "agents" do
    field(:name, :string)
    field(:avatar_ref, :string)
    field(:instructions, :string, default: "")
    field(:model, :string)
    field(:thinking_level, :string)
    field(:archived_at, :utc_datetime_usec)
    timestamps(type: :utc_datetime_usec)
  end

  def changeset(profile, attrs) do
    profile
    |> cast(attrs, [
      :name,
      :avatar_ref,
      :instructions,
      :model,
      :thinking_level
    ])
    |> normalize_text()
    |> normalize_instructions()
    |> validate_required([:name])
    |> validate_length(:name, max: 120)
    |> validate_length(:avatar_ref, max: 3)
    |> validate_format(:avatar_ref, ~r/\A[\p{L}\p{N}]+\z/u,
      message: "use up to three letters or numbers for avatar initials"
    )
    |> validate_length(:model, max: 240)
    |> validate_inclusion(:thinking_level, ~w(off minimal low medium high xhigh max))
    |> validate_length(:instructions, max: 65_536, count: :bytes)
    |> unique_constraint(:name)
  end

  defp normalize_text(changeset) do
    Enum.reduce([:name, :avatar_ref, :model], changeset, fn field, changeset ->
      update_change(changeset, field, &trim_text/1)
    end)
  end

  defp trim_text(nil), do: nil

  defp trim_text(value) do
    case String.trim(value) do
      "" -> nil
      text -> text
    end
  end

  defp normalize_instructions(changeset) do
    if is_nil(get_field(changeset, :instructions)),
      do: put_change(changeset, :instructions, ""),
      else: changeset
  end
end
