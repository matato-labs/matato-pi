defmodule WebApp.Channels.Delivery do
  use Ecto.Schema
  alias WebApp.Channels.Part

  schema "channel_deliveries" do
    field(:connection_id, :integer)
    field(:binding_id, :integer)
    field(:source_key, :string)
    field(:purpose, :string)
    field(:connection_epoch, :integer)
    field(:binding_epoch, :integer)
    field(:destination, :map)
    field(:state, :string, default: "pending")
    field(:operation, :string, default: "send")
    field(:error, :string)
    field(:current_part, :integer, default: 0)
    embeds_many(:parts, WebApp.Channels.Part, on_replace: :delete)
    timestamps(type: :utc_datetime_usec)
  end

  def build(source, b, c, {operation, payload}) do
    # Discord has half Telegram's UTF-16 budget; codepoints can consume two units.
    size = if c.provider == "discord", do: 1_000, else: 2_000

    payloads =
      if operation == "send",
        do:
          Enum.map(
            WebApp.Channels.Telegram.Render.parts(payload["text"], size),
            &%{"text" => &1}
          ),
        else: [payload]

    parts =
      payloads
      |> Enum.with_index()
      |> Enum.map(fn {part, position} ->
        %Part{position: position, text: part["text"] || "", payload: part}
      end)

    destination = destination_snapshot(c.provider, b)

    destination =
      if source[:request_hash],
        do: Map.put(destination, "request_hash", source.request_hash),
        else: destination

    %__MODULE__{
      connection_id: c.id,
      binding_id: b.id,
      source_key: source.key,
      purpose: source.purpose,
      operation: operation,
      connection_epoch: c.epoch,
      binding_epoch: b.epoch,
      destination: destination,
      parts: parts
    }
  end

  def destination_snapshot(provider, binding) do
    binding
    |> Map.take([:channel_key, :guild_key, :thread_key])
    |> Map.put(:physical_key, physical_key(provider, binding))
    |> Jason.encode!()
    |> Jason.decode!()
  end

  defp physical_key("discord", binding) do
    channel = if binding.thread_key == "", do: binding.channel_key, else: binding.thread_key
    Jason.encode!(["discord", channel])
  end

  defp physical_key("telegram", binding),
    do: Jason.encode!(["telegram", binding.channel_key, binding.thread_key])

  def supported_operation("telegram", "send"), do: :ok

  def supported_operation("discord", op)
      when op in [
             "send",
             "edit",
             "upload",
             "pin",
             "unpin",
             "pin_message",
             "unpin_message",
             "delete_message",
             "create_thread",
             "add_role",
             "remove_role"
           ],
      do: :ok

  def supported_operation(_provider, _operation), do: {:error, :unsupported_operation}

  def result_text(text) when is_binary(text) and byte_size(text) > 0, do: {:ok, text}
  def result_text(%{text: text}), do: result_text(text)
  def result_text(%{"text" => text}), do: result_text(text)

  def result_text(%{"content" => content}) when is_list(content) do
    content
    |> Enum.filter(&(&1["type"] == "text"))
    |> Enum.map_join("\n", & &1["text"])
    |> result_text()
  end

  def result_text(_result), do: {:error, :unsupported_result}
end
