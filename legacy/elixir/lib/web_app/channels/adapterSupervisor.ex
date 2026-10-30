defmodule WebApp.Channels.AdapterSupervisor do
  @moduledoc false
  use Supervisor

  def start_link({connection, module}) do
    Supervisor.start_link(__MODULE__, {connection, module},
      name: {:via, Registry, {WebApp.Channels.AdapterRegistry, connection.id}}
    )
  end

  @impl true
  def init({connection, module}) do
    Supervisor.init([{module, connection}], strategy: :one_for_one)
  end
end
