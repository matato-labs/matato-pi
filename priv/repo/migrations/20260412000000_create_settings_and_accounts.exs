defmodule WebApp.Repo.Migrations.CreateSettingsAndAccounts do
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
      timestamps(type: :utc_datetime_usec)
    end

    create table(:administrators, primary_key: false) do
      add(:id, :integer, primary_key: true)
      add(:email, :string, null: false)
      add(:password_hash, :binary, null: false)
      add(:password_salt, :binary, null: false)
      timestamps(type: :utc_datetime)
    end

    create table(:account_tokens) do
      add(:administrator_id, references(:administrators, on_delete: :delete_all), null: false)
      add(:token_hash, :binary, null: false)
      add(:kind, :string, null: false)
      add(:name, :string)
      add(:scopes, {:array, :string}, null: false, default: [])
      add(:expires_at, :utc_datetime)
      timestamps(type: :utc_datetime, updated_at: false)
    end

    create(unique_index(:account_tokens, [:token_hash]))
    create(index(:account_tokens, [:administrator_id]))
  end

  def down do
    raise "Restore a backup to reverse the settings and accounts migration without losing data"
  end
end
