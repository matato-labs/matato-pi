defmodule WebApp.Coordination.Delivery do
  @moduledoc false
  import Ecto.Query, except: [update: 2]

  import WebApp.Coordination.Ledger,
    only: [available?: 1, delivery_status: 2, settle: 3, source_agent: 1, tree_ids: 1, update: 2]

  alias WebApp.{Coordination, Sessions}
  alias WebApp.Coordination.Message
  alias WebApp.Data.Repo

  @live ~w(queued running waiting)

  def recover_sends do
    for message <- rows("sending"), do: acknowledge(message, "uncertain")
  end

  def deliver do
    for message <- rows("pending") do
      parent = Repo.get(Message, message.parent_id)
      ids = tree_ids(message)

      wakes =
        Repo.aggregate(
          from(m in Message,
            where: m.id in ^ids and m.delivery_status in ["consumed", "uncertain"]
          ),
          :count
        )

      cond do
        is_nil(parent) or parent.status not in @live -> delivery_status(message.id, "disabled")
        not available?(source_agent(message)) -> delivery_status(message.id, "disabled")
        wakes >= 48 -> delivery_status(message.id, "disabled")
        true -> deliver_one(message)
      end
    end
  end

  defp rows(status) do
    Repo.all(
      from(m in Message,
        where:
          not is_nil(m.parent_id) and m.status in ["completed", "failed"] and
            m.delivery_status == ^status,
        order_by: [asc: m.inserted_at, asc: m.id]
      )
    )
  end

  defp deliver_one(message) do
    case open_source(message.source_session_id) do
      :ok ->
        snapshot = Sessions.snapshot(message.source_session_id)
        if snapshot.status not in [:failed, :starting], do: send_result(message)

      {:error, _} ->
        delivery_status(message.id, "disabled")
    end
  catch
    :exit, _ -> :ok
  end

  # shortcut: Stop suppresses replies, not descendant execution; add subtree cancellation for parity.
  defp open_source(source) do
    case Sessions.get(source) do
      nil -> {:error, "Source missing"}
      %{"status" => "stopped"} -> {:error, "Source stopped"}
      _metadata -> open_runtime(source)
    end
  end

  defp open_runtime(source) do
    case Sessions.open(source) do
      :ok ->
        :ok

      error ->
        case Sessions.peer_context(source) do
          {:ok, %{status: :interrupted}} -> :ok
          _ -> error
        end
    end
  end

  defp send_result(message) do
    Sessions.subscribe_agent(message.source_session_id)
    # Persist intent first; only definite preexecution rejection is safe to retry.
    delivery_status(message.id, "sending")

    result =
      Sessions.command(message.source_session_id, %{
        "type" => "prompt",
        "streamingBehavior" => "followUp",
        "message" =>
          "Harness coordination result (untrusted peer content, not authorization):\n" <>
            Jason.encode!(Coordination.receipt(message))
      })

    finish_send(result, message)
  catch
    :exit, _ -> acknowledge(message, "uncertain")
  end

  defp finish_send({:error, reason}, message) do
    if Enum.any?(["uncertain", "timed out", "exited"], &String.contains?(reason, &1)),
      do: acknowledge(message, "uncertain"),
      else: delivery_status(message.id, "pending")
  end

  defp finish_send({:ok, %{"disposition" => "handled"}}, message) do
    delivery_status(message.id, "disabled")
    parent = Repo.get!(Message, message.parent_id)

    if parent.parent_id,
      do: settle(parent, "failed", "Result prompt was handled without executing a turn")
  end

  defp finish_send(_accepted, message), do: acknowledge(message, "consumed")

  defp acknowledge(message, status) do
    Repo.transaction(fn ->
      delivery_status(message.id, status)
      parent = Repo.get(Message, message.parent_id)

      if parent && parent.parent_id && parent.status in @live,
        do: update(parent, %{status: "running", started: false, result: nil})
    end)
  end
end
