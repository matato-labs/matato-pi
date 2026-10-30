defmodule WebAppWeb.SessionController do
  use WebAppWeb, :controller

  alias WebApp.Sessions

  def create(conn, params) do
    case create_session(params) do
      {:ok, session} ->
        conn |> put_status(:created) |> json(%{session: session})

      {:error, %Ecto.Changeset{} = changeset} ->
        errors = Ecto.Changeset.traverse_errors(changeset, fn {message, _options} -> message end)
        conn |> put_status(:unprocessable_entity) |> json(%{errors: errors})

      {:error, message} when is_binary(message) ->
        conn |> put_status(:unprocessable_entity) |> json(%{error: message})
    end
  end

  defp create_session(%{"session_file" => _file} = params), do: Sessions.register(params)
  defp create_session(params) when map_size(params) == 0, do: create_general()

  defp create_session(_params),
    do: {:error, "session_file is required to register a session"}

  defp create_general do
    with {:ok, id} <- Sessions.create_general(), do: {:ok, Sessions.get(id)}
  end
end
