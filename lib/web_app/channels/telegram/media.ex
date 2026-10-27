defmodule WebApp.Channels.Telegram.Media do
  @moduledoc """
  Provider-message attachment projection for Poller/Webhook callers. Use
  `metadata(message)` and `message["text"] || message["caption"] || ""` separately.
  Only opaque Telegram file IDs and exact message/chat identities are retained;
  no provider URLs, local paths or bot credentials. Largest photo by pixel area,
  at most four unique attachments. Albums retain media_group_id, not auto-merged.
  """
  @kinds ["animation", "sticker", "video", "video_note", "audio", "voice", "document"]

  def metadata(message) do
    photo =
      case field(message, :photo) || [] do
        [] -> []
        sizes -> [{"photo", Enum.max_by(sizes, &photo_area/1)}]
      end

    others = for kind <- @kinds, item = Map.get(message, kind), not is_nil(item), do: {kind, item}

    attachments =
      (photo ++ others)
      |> Enum.map(fn {kind, item} -> attachment(message, kind, item) end)
      |> Enum.reject(&is_nil/1)
      |> Enum.uniq_by(& &1["file_id"])
      |> Enum.take(4)

    result = %{"attachments" => attachments}

    case field(message, :media_group_id) do
      id when is_binary(id) and byte_size(id) in 1..200 -> Map.put(result, "media_group_id", id)
      _ -> result
    end
  end

  defp attachment(message, kind, item) do
    case field(item, :file_id) do
      id when is_binary(id) and byte_size(id) in 1..512 ->
        %{
          "file_id" => id,
          "kind" => kind,
          "content_type" => field(item, :mime_type),
          "filename" => field(item, :file_name),
          "channel_id" => stringify(field(field(message, :chat) || %{}, :id)),
          "message_id" => stringify(field(message, :message_id))
        }

      _ ->
        nil
    end
  end

  defp photo_area(item), do: (field(item, :width) || 0) * (field(item, :height) || 0)
  defp stringify(nil), do: ""
  defp stringify(value), do: to_string(value)
  defp field(map, key), do: Map.get(map, key, Map.get(map, Atom.to_string(key)))
end
