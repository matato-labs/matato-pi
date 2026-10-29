defmodule WebApp.ChannelsIngress do
  use Agent
  def start_link(_opts), do: Agent.start_link(fn -> [] end, name: __MODULE__)

  def receive_event(id, epoch, event) do
    calls = Agent.get_and_update(__MODULE__, fn calls -> {calls, calls ++ [event.event_key]} end)

    case calls do
      [] -> {:error, :storage_unavailable}
      _ -> WebApp.Channels.receive_event(id, epoch, event)
    end
  end
end
