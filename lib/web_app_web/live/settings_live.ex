defmodule WebAppWeb.SettingsLive do
  use WebAppWeb, :live_view

  alias WebApp.Settings

  @impl true
  def mount(_params, _session, socket) do
    configuration = Settings.get()

    {:ok,
     assign(socket,
       page_title: "Project settings",
       configuration: configuration,
       form: to_form(Settings.change(configuration))
     )}
  end

  @impl true
  def handle_event("validate", %{"configuration" => attrs}, socket) do
    changeset =
      socket.assigns.configuration |> Settings.change(attrs) |> Map.put(:action, :validate)

    {:noreply, assign(socket, form: to_form(changeset))}
  end

  def handle_event("save", %{"configuration" => attrs}, socket) do
    case Settings.update(attrs) do
      {:ok, configuration} ->
        {:noreply,
         socket
         |> assign(configuration: configuration, form: to_form(Settings.change(configuration)))
         |> put_flash(:info, "Project defaults saved")}

      {:error, changeset} ->
        {:noreply, assign(socket, form: to_form(changeset))}
    end
  end
end
