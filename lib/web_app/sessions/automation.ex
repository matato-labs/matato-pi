defmodule WebApp.Sessions.Automation do
  alias WebApp.Sessions.{Agent, Fanout, Registry}

  def run(agent_id, session_id, prompt) do
    case run_result(agent_id, session_id, prompt, "automation:#{Ecto.UUID.generate()}") do
      {:ok, _result} -> :ok
      error -> error
    end
  end

  def run_result(agent_id, session_id, prompt, source_key) do
    with {:ok, turn} <- Registry.automation_turn(agent_id, session_id, prompt, source_key) do
      id = turn["session_id"]
      :ok = Fanout.subscribe(id)
      pid = Agent.whereis(id)
      ref = if pid, do: Process.monitor(pid)

      try do
        result = await_result(id, turn["id"], ref)
        if match?({:error, _}, result), do: Registry.complete_automation(id, :failed)
        result
      after
        Fanout.unsubscribe(id)
        if ref, do: Process.demonitor(ref, [:flush])
      end
    end
  catch
    :exit, reason -> {:error, "Bot session disconnected: #{inspect(reason)}"}
  end

  defp await_result(id, turn_id, ref) do
    case WebApp.Sessions.turn_status(turn_id) do
      nil ->
        {:error, "Automation turn was deleted"}

      %{"status" => "completed", "result" => result} ->
        {:ok, %{turn_id: turn_id, session_id: id, result: result}}

      %{"status" => status, "error" => error}
      when status in ["failed", "cancelled", "uncertain"] ->
        {:error, error || "Bot session #{status}"}

      _ ->
        await_update(id, turn_id, ref)
    end
  end

  defp await_update(id, turn_id, ref) do
    receive do
      {:agent_update, ^id, _sequence, _update} ->
        await_result(id, turn_id, ref)

      {:DOWN, ^ref, :process, _pid, reason} ->
        {:error, "Bot session disconnected: #{inspect(reason)}"}
    after
      250 -> await_result(id, turn_id, ref)
    end
  end
end
