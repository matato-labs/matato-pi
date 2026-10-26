defmodule WebApp.Channels.Media do
  @moduledoc """
  Private, bounded artifacts. Callers pass opaque artifact IDs, never filesystem paths.
  `download/2` accepts provider-originated Discord attachment URLs only. Telegram
  file downloads must use `download_telegram/2` with a server-fetched file_path.
  Files are retained until `delete/1`; retained storage is capped at 100 MB/1000 files.
  Conversions are serialized and use at most one additional 10 MB scratch file.
  """
  @max_bytes 10_000_000
  @max_store 100_000_000
  @max_artifacts 1000

  # Ownership is task-local, but registration is durable before any bytes are written.
  def with_owner(register, fun) do
    previous = Process.put({__MODULE__, :owner}, register)

    try do
      fun.()
    after
      if previous,
        do: Process.put({__MODULE__, :owner}, previous),
        else: Process.delete({__MODULE__, :owner})
    end
  end

  def admit(data) do
    admit_owned(data, Process.get({__MODULE__, :owner}, fn _id -> :ok end))
  end

  def admit_owned(<<>>, _register), do: {:error, :empty_artifact}

  def admit_owned(data, register) when is_binary(data) and byte_size(data) <= @max_bytes do
    :global.trans({__MODULE__, self()}, fn ->
      with :ok <- prepare_root(),
           {:ok, used} <- usage(),
           true <- used.bytes + byte_size(data) <= @max_store and used.count < @max_artifacts do
        store(data, register)
      else
        false -> {:error, :storage_quota}
        error -> error
      end
    end)
  end

  def admit_owned(_, _register), do: {:error, :media_too_large}

  defp store(data, register) do
    id = Base.url_encode64(:crypto.strong_rand_bytes(24), padding: false)
    path = path(id)

    with :ok <- register.(id),
         :ok <- File.write(path, data, [:binary, :exclusive, :raw]),
         :ok <- File.chmod(path, 0o600) do
      {:ok, describe(id, data)}
    else
      error ->
        File.rm(path)
        error
    end
  end

  def read(%{id: id}), do: read(id)

  def read(id) do
    with :ok <- valid_id(id),
         :ok <- prepare_root(),
         {:ok, %{type: :regular, size: size}} when size <= @max_bytes <- File.lstat(path(id)),
         {:ok, data} <- File.read(path(id)) do
      {:ok, data, describe(id, data)}
    else
      _ -> {:error, :invalid_artifact}
    end
  end

  def delete(%{id: id}), do: delete(id)

  def delete(id) do
    with :ok <- valid_id(id), :ok <- prepare_root(), do: File.rm(path(id))
  end

  def download(:discord, url) do
    uri = URI.parse(url)

    if uri.scheme == "https" and uri.host in ["cdn.discordapp.com", "media.discordapp.net"] and
         is_nil(uri.userinfo) and uri.port == 443 and
         String.starts_with?(uri.path || "", "/attachments/") do
      fetch(url)
    else
      {:error, :untrusted_media_url}
    end
  end

  def download(_, _), do: {:error, :unsupported_media_provider}

  def download_telegram(connection, file_path) do
    if Regex.match?(~r/\A(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\z/, file_path) and
         not String.contains?(file_path, "..") do
      with {:ok, token} <- WebApp.Channels.Credentials.fetch(connection) do
        fetch("https://api.telegram.org/file/bot#{token}/#{file_path}")
      end
    else
      {:error, :invalid_provider_path}
    end
  end

  defp fetch(url) do
    into = fn {:data, data}, {request, response} ->
      body = (response.body || "") <> data

      if byte_size(body) <= @max_bytes do
        {:cont, {request, %{response | body: body}}}
      else
        {:halt, {request, %{response | status: 413, body: ""}}}
      end
    end

    options = Application.get_env(:web_app, :media_req_options, [])

    case Req.get(
           Keyword.merge(options,
             url: url,
             redirect: false,
             retry: false,
             raw: true,
             compressed: false,
             receive_timeout: 15_000,
             into: into
           )
         ) do
      {:ok, %{status: 200, body: body}} -> admit(body)
      {:ok, %{status: 413}} -> {:error, :media_too_large}
      {:ok, %{status: status}} -> {:error, {:download_rejected, status}}
      {:error, _} -> {:error, :download_failed}
    end
  end

  @doc "Converts an admitted audio artifact to bounded Ogg/Opus using ffmpeg, never a shell."
  def to_voice_note(artifact) do
    :global.trans({{__MODULE__, :conversion}, self()}, fn -> convert(artifact) end)
  end

  defp convert(artifact) do
    with {:ok, _data, %{content_type: "audio/" <> _} = source} <- read(artifact),
         executable when is_binary(executable) <- System.find_executable("ffmpeg"),
         timeout when is_binary(timeout) <- System.find_executable("timeout") do
      output = path(Base.url_encode64(:crypto.strong_rand_bytes(24), padding: false))

      args = [
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "ogg,wav,mp3",
        "-i",
        path(source.id),
        "-vn",
        "-t",
        "120",
        "-fs",
        Integer.to_string(@max_bytes),
        "-c:a",
        "libopus",
        "-f",
        "ogg",
        output
      ]

      try do
        with :ok <- run(timeout, ["--kill-after=2s", "30s", executable | args]),
             {:ok, data} <- File.read(output) do
          admit(data)
        end
      after
        File.rm(output)
      end
    else
      nil -> {:error, :conversion_tools_unavailable}
      _ -> {:error, :unsupported_audio}
    end
  end

  defp run(executable, args) do
    port =
      Port.open({:spawn_executable, executable}, [
        :binary,
        :exit_status,
        :stderr_to_stdout,
        args: args
      ])

    timer = Process.send_after(self(), {:media_timeout, port}, 35_000)

    try do
      await(port)
    after
      Process.cancel_timer(timer)
    end
  end

  defp await(port) do
    receive do
      {^port, {:data, _}} ->
        await(port)

      {^port, {:exit_status, 0}} ->
        :ok

      {^port, {:exit_status, code}} when code in [124, 137] ->
        {:error, :conversion_timeout}

      {^port, {:exit_status, _}} ->
        {:error, :conversion_failed}

      {:media_timeout, ^port} ->
        Port.close(port)
        {:error, :conversion_timeout}
    end
  end

  defp root,
    do:
      Application.get_env(
        :web_app,
        :channel_media_root,
        Path.join(System.user_home!(), ".local/share/pi-bot/channelMedia")
      )

  defp path(id), do: Path.join(root(), id)

  defp valid_id(id) when is_binary(id) do
    if Regex.match?(~r/\A[A-Za-z0-9_-]{32}\z/, id), do: :ok, else: {:error, :invalid_artifact}
  end

  defp valid_id(_), do: {:error, :invalid_artifact}

  defp prepare_root do
    with :ok <- File.mkdir_p(root()),
         {:ok, %{type: :directory}} <- File.lstat(root()) do
      File.chmod(root(), 0o700)
    else
      _ -> {:error, :unsafe_media_root}
    end
  end

  defp usage do
    with {:ok, entries} <- File.ls(root()) do
      Enum.reduce_while(entries, {:ok, %{bytes: 0, count: 0}}, &add_size/2)
    end
  end

  defp add_size(entry, {:ok, %{bytes: bytes, count: count}}) do
    case File.lstat(path(entry)) do
      {:ok, %{type: :regular, size: size}} ->
        {:cont, {:ok, %{bytes: bytes + size, count: count + 1}}}

      _ ->
        {:halt, {:error, :unsafe_media_store}}
    end
  end

  defp describe(id, data) do
    {type, extension} = mime(data)
    %{id: id, size: byte_size(data), content_type: type, filename: id <> extension}
  end

  defp mime(<<137, "PNG\r\n", 26, 10, _::binary>>), do: {"image/png", ".png"}
  defp mime(<<255, 216, 255, _::binary>>), do: {"image/jpeg", ".jpg"}
  defp mime(<<"GIF8", _::binary>>), do: {"image/gif", ".gif"}
  defp mime(<<"RIFF", _::binary-size(4), "WEBP", _::binary>>), do: {"image/webp", ".webp"}
  defp mime(<<"RIFF", _::binary-size(4), "WAVE", _::binary>>), do: {"audio/wav", ".wav"}
  defp mime(<<"OggS", _::binary>>), do: {"audio/ogg", ".ogg"}
  defp mime(<<"ID3", _::binary>>), do: {"audio/mpeg", ".mp3"}
  defp mime(_), do: {"application/octet-stream", ".bin"}
end
