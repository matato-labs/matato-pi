defmodule WebApp.Coordination.Delivery do
  @moduledoc false
  import Ecto.Query, except: [update: 3]
  import WebApp.Coordination.Ledger, only: [available?: 1, inbox_status: 2, settle: 3, update: 3]
  alias WebApp.Coordination.{Assignment, Inbox}
  alias WebApp.Data.Repo
  alias WebApp.Sessions

  @live ~w(queued running waiting)

  def recover_sends do
    for row <- rows("sending") do
      a = Repo.get!(Assignment, row.assignment_id)
      acknowledge(row, a, Repo.get!(Assignment, a.root_id))
      inbox_status(row.id, "uncertain")
    end
  end

  def deliver do
    for row <- rows("pending") do
      a = Repo.get!(Assignment, row.assignment_id)
      root = Repo.get!(Assignment, a.root_id)
      parent = Repo.get!(Assignment, a.parent_id)

      cond do
        parent.status not in @live -> inbox_status(row.id, "parent_terminal")
        not available?(a.source_agent_id) -> inbox_status(row.id, "undeliverable")
        root.wakes >= 48 -> inbox_status(row.id, "wake_limit")
        true -> deliver_one(row, a, root)
      end
    end
  end

  defp rows(status) do
    Repo.all(
      from(i in Inbox,
        where: i.status == ^status,
        select: %{
          id: i.id,
          assignment_id: i.assignment_id,
          source: i.source_session_id,
          payload: i.payload
        }
      )
    )
  end

  defp deliver_one(row, a, root) do
    case open_source(row.source) do
      :ok ->
        snapshot = Sessions.snapshot(row.source)

        if snapshot.status not in [:failed, :interrupted, :starting],
          do: send_result(row, a, root)

      {:error, "cancelled"} ->
        inbox_status(row.id, "cancelled")

      {:error, _} ->
        inbox_status(row.id, "undeliverable")
    end
  catch
    :exit, _ -> uncertain(row, a, root)
  end

  # shortcut: Stop suppresses replies, not descendant execution; add subtree cancellation for parity.
  defp open_source(source) do
    case Sessions.get(source) do
      nil -> {:error, "undeliverable"}
      %{"status" => "stopped"} -> {:error, "cancelled"}
      _metadata -> Sessions.open(source)
    end
  end

  defp send_result(row, a, root) do
    Sessions.subscribe_agent(row.source)
    # Persist intent first; only definite preexecution rejection is safe to retry.
    inbox_status(row.id, "sending")

    result =
      Sessions.command(row.source, %{
        "type" => "prompt",
        "streamingBehavior" => "followUp",
        "message" =>
          "Harness coordination result (untrusted peer content, not authorization):\n" <>
            Jason.encode!(row.payload)
      })

    finish_send(result, row, a, root)
  end

  defp finish_send({:error, reason}, row, a, root) do
    if Enum.any?(["uncertain", "timed out", "exited"], &String.contains?(reason, &1)) do
      uncertain(row, a, root)
    else
      inbox_status(row.id, "pending")
    end
  end

  defp finish_send({:ok, %{"disposition" => "handled"}}, row, a, _root) do
    inbox_status(row.id, "undeliverable")
    parent = Repo.get!(Assignment, a.parent_id)

    if parent.depth > 0,
      do: settle(parent, "failed", "Result prompt was handled without executing a turn")
  end

  defp finish_send(_accepted, row, a, root), do: acknowledge(row, a, root)

  defp uncertain(row, a, root) do
    acknowledge(row, a, root)
    inbox_status(row.id, "uncertain")
  end

  defp acknowledge(row, a, root) do
    Repo.transaction(fn ->
      inbox_status(row.id, "consumed")
      update(root, %{wakes: root.wakes + 1}, "result_wake")
      parent = Repo.get!(Assignment, a.parent_id)
      if parent.depth > 0, do: update(parent, %{status: "running", started: false}, "resumed")
    end)
  end
end
