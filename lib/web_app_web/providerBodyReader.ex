defmodule WebAppWeb.ProviderBodyReader do
  @moduledoc false

  def read_body(conn, options) do
    case conn.path_info do
      ["api", "providers", _id, provider] when provider in ["telegram", "discord"] ->
        case Plug.Conn.read_body(conn, Keyword.put(options, :length, 262_144)) do
          {:ok, body, conn} -> {:ok, body, Plug.Conn.assign(conn, :provider_raw_body, body)}
          other -> other
        end

      _ ->
        Plug.Conn.read_body(conn, options)
    end
  end
end
