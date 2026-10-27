defmodule WebApp.Channels.Connection do
  use Ecto.Schema
  import Ecto.Changeset

  schema "channel_connections" do
    field(:provider, :string)
    field(:label, :string)
    field(:secret_ref, :string)
    field(:bot_id, :string)
    field(:credential_fingerprint, :string, redact: true)
    field(:enabled, :boolean, default: false)
    field(:mode, :string)
    field(:state, :string, default: "disconnected")
    field(:last_error, :string)
    field(:epoch, :integer, default: 1)
    field(:cursor, :string)
    field(:next_attempt_at, :utc_datetime_usec)
    field(:agent_id, :integer)
    field(:allowed_sender_ids, {:array, :string}, default: [])
    field(:allowed_destination_ids, {:array, :string}, default: [])
    field(:config, :map, default: %{})
    timestamps(type: :utc_datetime_usec)
  end

  def changeset(record, attrs) do
    record
    |> cast(attrs, [
      :provider,
      :label,
      :secret_ref,
      :enabled,
      :mode,
      :agent_id,
      :allowed_sender_ids,
      :allowed_destination_ids,
      :config
    ])
    |> validate_required([:provider, :label, :secret_ref, :mode])
    |> validate_inclusion(:provider, ["telegram", "discord"])
    |> validate_mode()
    |> validate_change(:provider, fn :provider, provider ->
      if record.bot_id && provider != record.provider,
        do: [provider: "verified bot identity requires a new connection"],
        else: []
    end)
    |> validate_change(:allowed_sender_ids, &exact_ids/2)
    |> validate_change(:allowed_destination_ids, &exact_ids/2)
    |> foreign_key_constraint(:agent_id)
  end

  defp validate_mode(changeset) do
    modes =
      if get_field(changeset, :provider) == "telegram",
        do: ["polling"],
        else: ["gateway", "webhook"]

    validate_inclusion(changeset, :mode, modes)
  end

  defp exact_ids(field, ids) do
    if Enum.any?(ids, &(&1 == "" or String.contains?(&1, "*"))),
      do: [{field, "must contain exact nonempty IDs"}],
      else: []
  end
end
