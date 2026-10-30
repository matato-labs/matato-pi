defmodule WebApp.Accounts.LoginThrottle do
  use Agent

  def start_link(_options), do: Agent.start_link(fn -> [] end, name: __MODULE__)

  # A bounded global budget protects the single administrator's password verifier.
  def allow? do
    now = System.monotonic_time(:second)

    Agent.get_and_update(__MODULE__, fn attempts ->
      recent = Enum.filter(attempts, &(&1 > now - 60))
      if length(recent) < 10, do: {true, [now | recent]}, else: {false, recent}
    end)
  end
end
