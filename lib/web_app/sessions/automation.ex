defmodule WebApp.Sessions.Automation do
  alias WebApp.Sessions.{Agent, Fanout, Registry}

  def run(agent_id, name, prompt) do
    with {:ok, id} <-
           Registry.create_general(%{agent_id: agent_id, name: name, source: "automation"}) do
      :ok = Fanout.subscribe(id)
      ref = Process.monitor(Agent.whereis(id))

      try do
        result =
          case Agent.command(id, %{"type" => "prompt", "message" => prompt}) do
            :ok -> await_result(id, ref)
            {:ok, _data} -> await_result(id, ref)
            {:error, reason} -> {:error, reason}
          end

        if match?({:error, _}, result), do: Registry.complete_automation(id, :failed)
        result
      after
        Fanout.unsubscribe(id)
        Process.demonitor(ref, [:flush])
      end
    end
  catch
    :exit, reason -> {:error, "Bot session disconnected: #{inspect(reason)}"}
  end

  defp await_result(id, ref) do
    receive do
      {:agent_update, ^id, _sequence, _update} ->
        case Agent.snapshot(id).status do
          :settled ->
            :ok

          status when status in [:failed, :stopped, :interrupted] ->
            {:error, "Bot session #{status}"}

          _status ->
            await_result(id, ref)
        end

      {:DOWN, ^ref, :process, _pid, reason} ->
        {:error, "Bot session disconnected: #{inspect(reason)}"}
    end
  end
end
