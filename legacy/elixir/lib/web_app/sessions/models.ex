defmodule WebApp.Sessions.Models do
  alias WebApp.Sessions.{Agent, Framer}

  def list(session_id \\ nil, current \\ nil) do
    result =
      if session_id,
        do: Agent.command(session_id, %{"type" => "get_available_models"}),
        else: discover()

    case result do
      {:ok, %{"models" => models}} when is_list(models) -> {:ok, with_current(models, current)}
      _result -> {:error, "Could not load available models from Pi."}
    end
  end

  def with_current(models, nil), do: models

  def with_current(models, current) do
    if Enum.any?(models, &(&1["id"] == current["id"] and &1["provider"] == current["provider"])),
      do: models,
      else: [current | models]
  end

  def discover(executable \\ System.find_executable("pi"))
  def discover(nil), do: {:error, "Pi executable not found."}

  def discover(executable) do
    port =
      Port.open({:spawn_executable, String.to_charlist(executable)}, [
        :binary,
        :exit_status,
        :use_stdio,
        {:args, [~c"--mode", ~c"rpc", ~c"--no-session"]},
        {:env, [{~c"MIX_ENV", false}]}
      ])

    try do
      Port.command(port, Jason.encode!(%{id: "models", type: "get_available_models"}) <> "\n")
      await_models(port, "", System.monotonic_time(:millisecond) + 15_000)
    after
      if Port.info(port), do: Port.close(port)
    end
  rescue
    _error in [ArgumentError, ErlangError] -> {:error, "Could not start Pi model discovery."}
  end

  defp await_models(port, buffer, deadline) do
    receive do
      {^port, {:data, chunk}} ->
        {lines, rest} = Framer.push(buffer, chunk)
        response = Enum.find_value(lines, &model_response/1)

        cond do
          response -> response
          byte_size(rest) > 16_777_216 -> {:error, "Pi model response is too large."}
          true -> await_models(port, rest, deadline)
        end

      {^port, {:exit_status, _status}} ->
        {:error, "Pi exited before returning available models."}
    after
      max(0, deadline - System.monotonic_time(:millisecond)) ->
        {:error, "Pi model discovery timed out."}
    end
  end

  defp model_response(line) do
    case Jason.decode(line) do
      {:ok, %{"id" => "models", "type" => "response", "success" => true, "data" => data}} ->
        {:ok, data}

      {:ok, %{"id" => "models", "type" => "response", "success" => false}} ->
        {:error, "Pi could not list available models."}

      _record ->
        nil
    end
  end
end
