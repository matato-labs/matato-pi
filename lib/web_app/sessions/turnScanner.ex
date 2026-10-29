defmodule WebApp.Sessions.TurnScanner do
  @moduledoc false
  use GenServer
  alias WebApp.Sessions.{Agent, Registry, Turns}

  def start_link(options), do: GenServer.start_link(__MODULE__, options, name: __MODULE__)

  @impl true
  def init(_) do
    send(self(), :tick)
    {:ok, nil}
  end

  @impl true
  def handle_info(:tick, state) do
    scan()
    Process.send_after(self(), :tick, 250)
    {:noreply, state}
  end

  def scan do
    Turns.recover()

    Turns.queued()
    |> Enum.uniq_by(& &1.session_id)
    |> Enum.each(&dispatch/1)
  end

  defp dispatch(turn) do
    unless Turns.admitted?(turn.session_id) do
      case Registry.open(turn.session_id) do
        :ok -> Agent.admit(turn.session_id, turn.id)
        {:error, reason} -> Turns.fail_queued(turn.id, reason)
      end
    end
  catch
    :exit, _ -> :ok
  end
end
