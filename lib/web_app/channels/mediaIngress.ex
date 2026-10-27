defmodule WebApp.Channels.MediaIngress do
  @moduledoc """
  `prepare(connection, normalized_event)` returns supported Pi message/images only.
  Invoke AFTER authenticated provider normalization and epoch admission. Event keys
  may be atoms or persisted JSON strings. Discord attachment identities must match
  the event and CDN path. No arbitrary URLs/paths or model-provided artifacts.
  Maximum four attachments/10MB total, 5MB per inline image. GIFs, documents,
  and other files remain private with absolute local paths passed to Pi.
  Audio attachments are rejected. No attachment is automatically executed. Retained files use
  Media retention/quota and require explicit deletion by the caller.
  Telegram IDs come from Telegram.Media.metadata/1 and are resolved via getFile;
  only its server-returned bounded relative file_path may be downloaded.
  """
  alias WebApp.Channels.Media

  def prepare(connection, event) do
    case prepare_owned(connection, event, fn _id -> :ok end) do
      {:ok, input, _retained} -> {:ok, input}
      error -> error
    end
  end

  @doc false
  def prepare_owned(connection, event, register) do
    Media.with_owner(register, fn -> prepare_input(connection, event) end)
  end

  defp prepare_input(connection, event) do
    attachments = field(field(event, :metadata) || %{}, :attachments) || []

    with true <- field(event, :actor_key) in connection.allowed_sender_ids,
         true <- field(event, :channel_key) in connection.allowed_destination_ids,
         true <- is_list(attachments) and length(attachments) <= 4 do
      initial = %{input: %{"message" => field(event, :text) || ""}, bytes: 0, retained: []}

      attachments
      |> Enum.reduce_while({:ok, initial}, fn item, {:ok, state} ->
        prepare_item(connection, event, item, state)
      end)
      |> case do
        {:ok, state} -> {:ok, state.input, Enum.map(state.retained, & &1.id)}
        error -> error
      end
    else
      false -> {:error, :media_policy_rejected}
    end
  end

  defp prepare_item(connection, event, item, state) do
    result =
      with :ok <- identity(connection, event, item),
           :ok <- supported_media(item),
           {:ok, artifact} <- download(connection, item) do
        consume(artifact, state)
      end

    case result do
      {:ok, next} ->
        {:cont, {:ok, next}}

      error ->
        Enum.each(state.retained, &Media.delete/1)
        {:halt, error}
    end
  end

  defp identity(%{provider: "discord"}, event, item) do
    url = field(item, :url)
    channel = field(event, :channel_key)
    id = field(item, :id)
    uri = if is_binary(url), do: URI.parse(url), else: %URI{}
    path = String.split(uri.path || "", "/")
    actual = {field(item, :provider), field(item, :channel_id), field(item, :message_id)}
    expected = {"discord", channel, field(event, :external_message_key)}

    if actual == expected and is_binary(id) and id != "" and
         match?(["", "attachments", ^channel, ^id, filename] when filename != "", path),
       do: :ok,
       else: {:error, :attachment_identity_mismatch}
  end

  defp identity(%{provider: "telegram"}, event, item) do
    route = {field(item, :channel_id), field(item, :message_id)}
    id = field(item, :file_id)

    valid_kind =
      field(item, :kind) in [
        "photo",
        "document",
        "animation",
        "sticker",
        "video",
        "video_note",
        "audio",
        "voice"
      ]

    if route == {field(event, :channel_key), field(event, :external_message_key)} and
         is_binary(id) and byte_size(id) in 1..512 and valid_kind,
       do: :ok,
       else: {:error, :attachment_identity_mismatch}
  end

  defp identity(_, _, _), do: {:error, :unsupported_media_provider}

  defp supported_media(item) do
    audio? =
      field(item, :kind) in ["audio", "voice"] or
        String.starts_with?(field(item, :content_type) || "", "audio/") or
        String.downcase(Path.extname(field(item, :filename) || "")) in ~w(.mp3 .wav .ogg .oga .opus .flac .aac .m4a .aiff .aif .amr .wma)

    if audio?, do: {:error, :audio_not_supported}, else: :ok
  end

  defp download(%{provider: "discord"}, item), do: Media.download(:discord, field(item, :url))

  defp download(%{provider: "telegram"} = connection, item) do
    id = field(item, :file_id)

    with {:ok, file} <-
           WebApp.Channels.Telegram.Client.request(connection, "getFile", %{file_id: id}),
         %{"file_id" => ^id, "file_path" => path} <- file,
         true <- is_binary(path),
         true <- valid_file_size?(Map.get(file, "file_size", 0)) do
      Media.download_telegram(connection, path)
    else
      {:error, _} = error -> error
      _ -> {:error, :invalid_provider_file}
    end
  end

  defp valid_file_size?(size), do: is_integer(size) and size in 0..10_000_000

  defp consume(artifact, state) do
    result =
      with {:ok, data, info} <- Media.read(artifact),
           true <- state.bytes + info.size <= 10_000_000 do
        prepare_artifact(artifact, {data, info}, %{state | bytes: state.bytes + info.size})
      else
        false -> {:error, :media_too_large}
        error -> error
      end

    case result do
      {:ok, next, :retain} ->
        {:ok, %{next | retained: [artifact | next.retained]}}

      {:ok, next, :delete} ->
        Media.delete(artifact)
        {:ok, next}

      error ->
        Media.delete(artifact)
        error
    end
  end

  defp prepare_artifact(_artifact, {data, %{content_type: mime, size: size}}, state)
       when mime in ["image/png", "image/jpeg", "image/webp"] and size <= 5_000_000 do
    image = %{"type" => "image", "data" => Base.encode64(data), "mimeType" => mime}
    input = Map.update(state.input, "images", [image], &(&1 ++ [image]))
    {:ok, %{state | input: input}, :delete}
  end

  defp prepare_artifact(artifact, {_data, info}, state) do
    with {:ok, path} <- Media.local_path(artifact) do
      text =
        "[Private attachment path: #{Jason.encode!(path)}; #{info.content_type}; #{info.size} bytes]"

      {:ok, append(state, text), :retain}
    end
  end

  defp append(state, text),
    do: %{state | input: Map.update!(state.input, "message", &(&1 <> "\n" <> text))}

  defp field(map, key), do: Map.get(map, key, Map.get(map, Atom.to_string(key)))
end
