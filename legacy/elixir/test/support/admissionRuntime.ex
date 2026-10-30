defmodule WebApp.AdmissionRuntime do
  use Agent

  def start_link(_opts),
    do:
      Agent.start_link(fn -> %{turns: %{}, order: [], created: [], deleted: []} end,
        name: __MODULE__
      )

  def create_general(attrs) do
    Agent.update(__MODULE__, &%{&1 | created: &1.created ++ [attrs.id]})
    {:ok, attrs.id}
  end

  def open(_id), do: :ok
  def delete(id), do: Agent.update(__MODULE__, &%{&1 | deleted: &1.deleted ++ [id]})
  def turn_by_source(key), do: Agent.get(__MODULE__, &Map.get(&1.turns, key))

  def turn_status(id) do
    turn_by_source(id)
  catch
    :exit, {:noproc, _call} -> nil
  end

  def state, do: Agent.get(__MODULE__, & &1)

  def enqueue_turn(session_id, _input, source) do
    Agent.get_and_update(__MODULE__, fn state ->
      turn = %{"id" => source.key, "session_id" => session_id, "status" => "queued"}

      {{:ok, turn},
       %{
         state
         | turns: Map.put(state.turns, source.key, turn),
           order: state.order ++ [source.key]
       }}
    end)
  end
end
