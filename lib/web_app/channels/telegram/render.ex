defmodule WebApp.Channels.Telegram.Render do
  @moduledoc "Plain text avoids provider markup injection; split below Telegram's UTF-16 limit."
  def parts(text, size \\ 2_000),
    do: text |> String.codepoints() |> Enum.chunk_every(size) |> Enum.map(&Enum.join/1)
end
