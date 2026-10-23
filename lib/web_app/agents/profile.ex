defmodule WebApp.Agents.Profile do
  use Ecto.Schema
  import Ecto.Changeset

  schema "agents" do
    field(:key, :string)
    field(:name, :string)
    field(:avatar_ref, :string)
    field(:instructions, :string, default: "")
    field(:provider, :string)
    field(:model, :string)
    field(:thinking_level, :string, default: "off")
    field(:enabled, :boolean, default: true)
    field(:archived_at, :utc_datetime_usec)
    timestamps(type: :utc_datetime_usec)
  end

  def changeset(profile, attrs) do
    profile
    |> cast(attrs, [
      :key,
      :name,
      :avatar_ref,
      :instructions,
      :provider,
      :model,
      :thinking_level,
      :enabled
    ])
    |> normalize_text()
    |> normalize_instructions()
    |> validate_required([:key, :name, :thinking_level, :enabled])
    |> validate_length(:key, max: 80)
    |> validate_length(:name, max: 120)
    |> validate_length(:avatar_ref, max: 3)
    |> validate_format(:avatar_ref, ~r/\A[\p{L}\p{N}]+\z/u,
      message: "use up to three letters or numbers for avatar initials"
    )
    |> validate_length(:provider, max: 240)
    |> validate_length(:model, max: 240)
    |> validate_format(:key, ~r/\A[a-z][a-z0-9-]*\z/)
    |> validate_inclusion(:thinking_level, ~w(off minimal low medium high xhigh max))
    |> validate_length(:instructions, max: 65_536, count: :bytes)
    |> validate_model_pair()
    |> immutable_key(profile)
    |> validate_archive(profile)
    |> check_constraint(:enabled,
      name: :agents_archived_disabled,
      message: "cannot enable an archived agent; reload the profile"
    )
    |> unique_constraint(:key)
  end

  defp normalize_text(changeset) do
    Enum.reduce([:key, :name, :avatar_ref, :provider, :model], changeset, fn field, changeset ->
      update_change(changeset, field, fn
        nil -> nil
        value -> if String.trim(value) == "", do: nil, else: String.trim(value)
      end)
    end)
  end

  defp validate_archive(changeset, %{archived_at: nil}), do: changeset

  defp validate_archive(changeset, _profile) do
    if get_field(changeset, :enabled),
      do: add_error(changeset, :enabled, "cannot enable an archived agent"),
      else: changeset
  end

  defp normalize_instructions(changeset) do
    if is_nil(get_field(changeset, :instructions)),
      do: put_change(changeset, :instructions, ""),
      else: changeset
  end

  defp validate_model_pair(changeset) do
    if is_nil(get_field(changeset, :provider)) == is_nil(get_field(changeset, :model)),
      do: changeset,
      else: add_error(changeset, :model, "provider and model must both be set or both be blank")
  end

  defp immutable_key(changeset, %{id: nil}), do: changeset

  defp immutable_key(changeset, profile) do
    if get_field(changeset, :key) == profile.key,
      do: changeset,
      else: add_error(changeset, :key, "cannot be changed")
  end
end
