defmodule WebApp.ChannelsRuntime do
  use Agent
  def start_link(_opts), do: Agent.start_link(fn -> %{} end, name: __MODULE__)

  def create_general(attrs), do: {:ok, attrs.id}
  def delete(_id), do: :ok
  def turn_by_source(key), do: Agent.get(__MODULE__, &Map.get(&1, key))

  def open(_id), do: :ok
  def peer_context(_id), do: {:ok, %{agent_id: nil, generation: "runtime-generation"}}

  def enqueue_turn(session_id, input, source) do
    Agent.get_and_update(__MODULE__, fn turns ->
      turn =
        Map.get(turns, source.key, %{
          "id" => source.key,
          "session_id" => session_id,
          "status" => "completed",
          "result" => "Reply: " <> input["message"]
        })

      {{:ok, turn}, Map.put(turns, source.key, turn)}
    end)
  end

  def turn_status(id), do: Agent.get(__MODULE__, &Map.get(&1, id))
end
