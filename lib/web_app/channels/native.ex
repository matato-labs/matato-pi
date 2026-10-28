defmodule WebApp.Channels.Native do
  @moduledoc "Optional native actions are disabled, including legacy queued mutations."

  def capabilities(_connection), do: []
  def capabilities(_connection, _binding), do: []
  def perform(_context, _action), do: {:error, :unsupported_action}

  def send(_connection, _destination, _operation, _payload),
    do: {:error, {:rejected, :unsupported_action}}
end
