defmodule WebApp.Coordination.Ledger do
  @moduledoc false
  import Ecto.Query, except: [update: 2]
  alias WebApp.{Agents, Sessions}
  alias WebApp.Coordination.Message
  alias WebApp.Data.Repo

  def settle(message, status, result),
    do: update(message, %{status: status, result: String.slice(result, 0, 24_000)})

  def update(message, attrs), do: message |> Ecto.Changeset.change(attrs) |> Repo.update!()

  def delivery_status(id, status) do
    Repo.update_all(from(m in Message, where: m.id == ^id),
      set: [delivery_status: status, updated_at: DateTime.utc_now()]
    )
  end

  def available?(id) when is_integer(id) do
    case Agents.get(id) do
      nil -> false
      profile -> is_nil(profile.archived_at)
    end
  end

  def available?(_id), do: false

  def source_agent(message) do
    case Sessions.get(message.source_session_id) do
      nil -> nil
      source -> source["agent_id"]
    end
  end

  def lineage(%{parent_id: nil} = message), do: [message]
  def lineage(message), do: [message | lineage(Repo.get!(Message, message.parent_id))]

  def tree_ids(message) do
    root = message |> lineage() |> List.last()

    Repo.query!(
      """
      WITH RECURSIVE tree(id) AS (
        SELECT id FROM bot_messages WHERE id = ?
        UNION
        SELECT m.id FROM bot_messages m JOIN tree t ON m.parent_id = t.id
      )
      SELECT id FROM tree
      """,
      [root.id]
    ).rows
    |> List.flatten()
  end
end
