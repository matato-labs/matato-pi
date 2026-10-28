defmodule WebAppWeb.ChannelLive do
  use WebAppWeb, :live_view

  alias WebApp.Channels

  @impl true
  def mount(_params, _session, socket) do
    {:ok, assign(socket, page_title: "Channels")}
  end

  @impl true
  def handle_params(params, _uri, socket) do
    provider = if params["integration"] == "discord", do: "discord", else: "telegram"
    {:noreply, socket |> assign(provider: provider, form_error: nil) |> load_integration()}
  end

  @impl true
  def handle_event("configure", %{"connection" => params}, socket) do
    ids = String.split(params["allow_list"] || "", ~r/[\s,]+/, trim: true) |> Enum.uniq()
    result = Channels.save_integration(socket.assigns.provider, params["bot_token"] || "", ids)
    socket = load_integration(socket)

    case result do
      {:ok, _connection} ->
        {:noreply,
         socket |> assign(form_error: nil) |> put_flash(:info, "Integration connected.")}

      {:error, reason} ->
        {:noreply,
         assign(socket,
           form: integration_form(Enum.join(ids, "\n")),
           form_error: error_message(reason)
         )}
    end
  end

  defp load_integration(socket) do
    connection = Enum.find(Channels.list_connections(), &(&1.provider == socket.assigns.provider))
    ids = if connection, do: Enum.join(connection.allowed_sender_ids, "\n"), else: ""
    assign(socket, connection: connection, form: integration_form(ids))
  end

  defp integration_form(ids),
    do: to_form(%{"bot_token" => "", "allow_list" => ids}, as: :connection)

  defp error_message(%Ecto.Changeset{}),
    do: "Enter at least one exact user ID. Wildcards are not allowed."

  defp error_message(:token_required), do: "Enter a bot token to connect this integration."
  defp error_message(:invalid_token), do: "The bot token is too long."

  defp error_message(:not_configured),
    do: "Encrypted token storage is not configured on this server."

  defp error_message(_reason),
    do: "Could not connect. Check the bot token and provider access, then save again."

  defp provider_name("telegram"), do: "Telegram"
  defp provider_name("discord"), do: "Discord"
end
