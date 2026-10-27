defmodule WebApp.Channels.Commands do
  @moduledoc false
  alias WebApp.{Channels, Sessions}
  alias WebApp.Channels.{Binding, Connection, Delivery}
  alias WebApp.Data.Repo

  @controls ~w(/stop /reset /new)
  @commands @controls ++ ~w(/help /status)

  def control?(text), do: command(text) in @controls

  def run(_connection, _binding, %{payload: %{"text" => text}} = event) do
    case command(text) do
      nil -> :continue
      name -> execute(event, name, text)
    end
  end

  def run(_connection, _binding, _event), do: :continue

  defp execute(event, name, text) do
    with {:ok, binding} <- current_binding(event) do
      case Repo.get_by(Delivery,
             connection_id: event.connection_id,
             source_key: "command:#{event.id}"
           ) do
        nil -> perform(binding, event, name, text)
        delivery -> {:command_completed, delivery.id}
      end
    end
  end

  defp perform(binding, event, name, text) do
    args = text |> String.trim() |> String.split(~r/\s+/, parts: 2)

    case args do
      [_command] -> apply_command(binding, event, name)
      _ -> reply(binding, event, "This command does not accept arguments.")
    end
  end

  defp apply_command(binding, event, "/help") do
    reply(
      binding,
      event,
      "Send text or an attachment. Images go to Pi; other supported files are provided as local paths. Audio is not supported. " <>
        "/status shows this route; /stop stops its work; /new or /reset opens fresh history. " <>
        "Native actions need explicit operator configuration."
    )
  end

  defp apply_command(binding, event, "/status"),
    do:
      reply(binding, event, "Route #{binding.id}: #{binding.state}; generation #{binding.epoch}.")

  defp apply_command(binding, event, "/stop") do
    with :ok <- stop_runtime(binding.session_id) do
      reply(
        binding,
        event,
        "Stopped this conversation's runtime and queued turns. History is preserved."
      )
    end
  end

  defp apply_command(binding, event, name) when name in ["/new", "/reset"] do
    with :ok <- stop_runtime(binding.session_id),
         {:ok, replacement} <- Channels.reset_binding(binding.id, binding.epoch) do
      reply(
        replacement,
        event,
        "Started a fresh conversation binding. Previous history is preserved."
      )
    end
  end

  defp stop_runtime(nil), do: :ok

  defp stop_runtime(id) do
    with :ok <- Sessions.stop(id) do
      case Sessions.peer_context(id) do
        {:error, _reason} -> :ok
        _ -> {:error, :runtime_stop_not_confirmed}
      end
    end
  end

  defp reply(binding, event, text) do
    source = %{
      key: "command:#{event.id}",
      purpose: "information",
      expected_binding_epoch: binding.epoch
    }

    case Channels.enqueue_delivery(source, binding.id, text) do
      {:ok, delivery} -> {:command_completed, delivery.id}
      error -> error
    end
  end

  defp current_binding(event) do
    with %Connection{enabled: true, state: "connected", epoch: epoch} = connection <-
           Repo.get(Connection, event.connection_id),
         true <- epoch == event.connection_epoch,
         %Binding{state: "active", epoch: epoch} = binding <- Repo.get(Binding, event.binding_id),
         true <- epoch == event.binding_epoch,
         true <- event.payload["actor_key"] in connection.allowed_sender_ids,
         true <- binding.channel_key in connection.allowed_destination_ids do
      {:ok, binding}
    else
      _ -> {:error, :forbidden_or_stale}
    end
  end

  defp command(text) when is_binary(text) do
    first = text |> String.trim() |> String.split(~r/\s+/, parts: 2) |> List.first()
    if first in @commands, do: first
  end

  defp command(_text), do: nil
end
