defmodule WebApp.Repo.Migrations.CreateKeyValueSettings do
  use Ecto.Migration

  def up do
    create table(:configuration, primary_key: false) do
      add(:key, :string, primary_key: true)
      add(:value, :map, null: false)
      timestamps(type: :utc_datetime_usec)
    end

    execute("""
    INSERT INTO configuration (key, value, inserted_at, updated_at)
    SELECT 'execution.model', json_object('value', model), inserted_at, updated_at FROM settings
    """)

    execute("""
    INSERT INTO configuration (key, value, inserted_at, updated_at)
    SELECT 'execution.thinkingLevel', json_object('value', thinking_level), inserted_at, updated_at FROM settings
    """)

    drop(table(:settings))

    create table(:secrets, primary_key: false) do
      add(:key, :string, primary_key: true)
      add(:ciphertext, :binary, null: false)
      add(:key_version, :string, null: false)
      timestamps(type: :utc_datetime_usec)
    end
  end

  def down do
    raise "Restore a backup to reverse encrypted settings migration without losing configuration"
  end
end
