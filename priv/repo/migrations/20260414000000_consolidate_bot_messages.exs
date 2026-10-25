defmodule WebApp.Data.Repo.Migrations.ConsolidateBotMessages do
  use Ecto.Migration

  @delivery ~w(pending sending consumed uncertain)
  @live ~w(queued running waiting)

  def up do
    messages = rows("bot_messages")
    by_id = Map.new(messages, &{&1["id"], &1})
    Enum.each(messages, &validate_tree!(&1, by_id, MapSet.new()))
    inbox = Map.new(rows("coordination_inbox"), &{&1["assignment_id"], &1})
    Enum.each(inbox, fn {id, row} -> validate_inbox!(row, by_id[id]) end)

    alter table(:bot_messages) do
      add(:thread_mode, :string, null: false, default: "standing")
      add(:delivery_status, :string, null: false, default: "disabled")
    end

    flush()
    Enum.each(messages, &normalize!(&1, inbox[&1["id"]]))
    Enum.each(rows("coordination_threads"), &preserve_thread!/1)
    routed = Map.new(rows("bot_messages"), &{&1["id"], &1})
    Enum.each(inbox, fn {id, row} -> validate_inbox!(row, routed[id]) end)

    drop(index(:bot_messages, [:root_id], name: :coordination_assignments_root_id_index))

    alter table(:bot_messages) do
      remove(:root_id)
      remove(:source_agent_id)
      remove(:options)
      remove(:depth)
      remove(:attempts)
      remove(:wakes)
    end

    drop(table(:coordination_inbox))
    drop(table(:coordination_events))
    drop(table(:coordination_threads))
    create(index(:bot_messages, [:source_session_id, :recipient_id, :thread_mode]))
    create(index(:bot_messages, [:parent_id]))
    create(index(:bot_messages, [:delivery_status, :status]))
  end

  def down do
    raise "ConsolidateBotMessages is irreversible: coordination logs and options were deleted"
  end

  defp rows(table) do
    result = repo().query!("SELECT * FROM #{table}")
    Enum.map(result.rows, &Map.new(Enum.zip(result.columns, &1)))
  end

  defp validate_tree!(row, by_id, seen) do
    if MapSet.member?(seen, row["id"]), do: invalid!("cyclic parent links")

    validate_parent!(row, by_id, seen)
  end

  defp validate_parent!(%{"parent_id" => nil} = row, _by_id, _seen) do
    if row["root_id"] != row["id"] or row["depth"] != 0,
      do: invalid!("invalid root #{row["id"]}")
  end

  defp validate_parent!(row, by_id, seen) do
    parent = by_id[row["parent_id"]] || invalid!("orphan parent #{row["parent_id"]}")

    if row["root_id"] != parent["root_id"] or row["depth"] != parent["depth"] + 1,
      do: invalid!("invalid tree #{row["id"]}")

    validate_tree!(parent, by_id, MapSet.put(seen, row["id"]))
  end

  defp validate_inbox!(_inbox, nil), do: invalid!("orphan inbox")

  defp validate_inbox!(inbox, row) do
    expected = %{
      "requestId" => row["id"],
      "outcome" => row["status"],
      "threadId" => row["session_id"],
      "botId" => to_string(row["recipient_id"]),
      "parentId" => row["parent_id"],
      "result" => row["result"]
    }

    if decode(inbox["payload"]) != expected or
         inbox["source_session_id"] != row["source_session_id"] do
      invalid!("inbox snapshot differs from message #{row["id"]}")
    end
  end

  defp normalize!(row, inbox) do
    options = decode(row["options"])
    root? = is_nil(row["parent_id"])
    mode = if root?, do: "new", else: Map.get(options, "thread", "standing")
    if mode not in ~w(standing new), do: invalid!("invalid thread mode #{row["id"]}")

    delivery =
      cond do
        root? or options["reply"] == "none" -> "disabled"
        inbox -> inbox_delivery(inbox["status"])
        row["status"] in @live -> "pending"
        true -> "disabled"
      end

    message = if root?, do: row["message"], else: prompt(row["message"], options)

    repo().query!(
      "UPDATE bot_messages SET message = ?, thread_mode = ?, delivery_status = ? WHERE id = ?",
      [message, mode, delivery, row["id"]]
    )
  end

  defp inbox_delivery(status) when status in @delivery, do: status
  defp inbox_delivery(_status), do: "disabled"

  defp prompt(message, options) do
    guidance =
      if options["consult"] == true,
        do:
          "Consultation only: answer from existing knowledge; take no actions. This is guidance, not a sandbox.",
        else: "Execute this assignment with your own tools and permissions."

    guidance <>
      "\nMessage:\n" <> message <> "\nDone when: " <> (options["done_when"] || "") <> "\n"
  end

  defp preserve_thread!(thread) do
    source = thread["source_session_id"]
    recipient = thread["recipient_id"]
    session = thread["session_id"]

    repo().query!(
      """
      UPDATE bot_messages SET session_id = ?
      WHERE source_session_id = ? AND recipient_id = ? AND thread_mode = 'standing'
        AND session_id IS NULL AND status = 'queued' AND parent_id IS NOT NULL
      """,
      [session, source, recipient]
    )

    matches =
      repo().query!(
        """
        SELECT id FROM bot_messages WHERE source_session_id = ? AND recipient_id = ?
          AND thread_mode = 'standing' AND session_id = ? AND parent_id IS NOT NULL
        """,
        [source, recipient, session]
      )

    if matches.rows == [], do: invalid!("orphan standing thread #{thread["id"]}")

    # Keep the explicit mapping authoritative even when a newer old session still exists.
    repo().query!(
      """
      UPDATE bot_messages SET thread_mode = 'new'
      WHERE source_session_id = ? AND recipient_id = ? AND thread_mode = 'standing'
        AND session_id IS NOT NULL AND session_id != ?
      """,
      [source, recipient, session]
    )
  end

  defp decode(value) when is_binary(value), do: Jason.decode!(value)
  defp decode(value) when is_map(value), do: value
  defp invalid!(reason), do: raise("Cannot consolidate bot messages: #{reason}")
end
