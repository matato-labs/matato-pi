defmodule WebApp.Channels.ConnectionTest do
  use ExUnit.Case, async: true

  alias WebApp.Channels.Connection

  test "providers accept only their supported transport on create and update" do
    for {provider, supported, unsupported} <- [
          {"telegram", "polling", ["webhook", "gateway"]},
          {"discord", "gateway", ["webhook", "polling"]}
        ] do
      attrs = %{provider: provider, label: "Transport", secret_ref: "test", mode: supported}
      changeset = Connection.changeset(%Connection{}, attrs)
      assert changeset.valid?
      connection = Ecto.Changeset.apply_changes(changeset)

      for mode <- unsupported do
        create = Connection.changeset(%Connection{}, %{attrs | mode: mode})
        update = Connection.changeset(connection, %{mode: mode})
        refute create.valid?
        refute update.valid?
        assert create.errors[:mode]
        assert update.errors[:mode]
      end
    end
  end
end
