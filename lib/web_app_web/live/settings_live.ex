defmodule WebAppWeb.SettingsLive do
  use WebAppWeb, :live_view

  alias WebApp.Settings

  @impl true
  def mount(_params, _session, socket) do
    configuration = Settings.get()

    {:ok,
     socket
     |> assign(
       page_title: "Settings",
       section: "general",
       dirty: false,
       configuration: configuration,
       secrets_configured: Settings.secrets_configured?(),
       secret_revision: 0,
       secret_form: to_form(%{}, as: :secret),
       form: to_form(Settings.change(configuration))
     )
     |> stream_configure(:secrets,
       dom_id: fn secret -> "secret-" <> Base.url_encode64(secret.key, padding: false) end
     )
     |> stream(:secrets, [])}
  end

  @impl true
  def handle_params(params, _uri, socket) do
    section = if params["section"] == "secrets", do: "secrets", else: "general"
    configuration = Settings.get()

    socket =
      assign(socket,
        section: section,
        configuration: configuration,
        form: to_form(Settings.change(configuration)),
        dirty: false
      )

    socket =
      if section == "secrets",
        do: stream(socket, :secrets, Settings.list_secrets(), reset: true),
        else: socket

    {:noreply, socket}
  end

  @impl true
  def handle_event("validate", %{"configuration" => attrs}, socket) do
    changeset =
      socket.assigns.configuration |> Settings.change(attrs) |> Map.put(:action, :validate)

    {:noreply, assign(socket, form: to_form(changeset), dirty: changeset.changes != %{})}
  end

  def handle_event("save", %{"configuration" => attrs}, socket) do
    case Settings.update(attrs) do
      {:ok, configuration} ->
        {:noreply,
         socket
         |> assign(
           configuration: configuration,
           form: to_form(Settings.change(configuration)),
           dirty: false
         )
         |> put_flash(:info, "Project defaults saved")}

      {:error, changeset} ->
        {:noreply, assign(socket, form: to_form(changeset))}
    end
  end

  def handle_event("save_secret", %{"secret" => attrs}, socket) do
    socket =
      assign(socket,
        secret_form: to_form(%{}, as: :secret),
        secret_revision: socket.assigns.secret_revision + 1
      )

    case Settings.put_secret(attrs) do
      :ok ->
        {:noreply,
         socket
         |> stream(:secrets, Settings.list_secrets(), reset: true)
         |> put_flash(:info, "Secret saved. Its value will not be shown again.")}

      {:error, :not_configured} ->
        {:noreply,
         put_flash(socket, :error, "Configure the deployment encryption keyring first.")}

      {:error, :invalid_secret} ->
        {:noreply,
         socket
         |> put_flash(
           :error,
           "Use a dotted key such as service.apiKey and a value of 1–16,384 characters."
         )}
    end
  end

  def handle_event("replace_secret", %{"key" => key}, socket) do
    {:noreply,
     assign(socket,
       secret_form: to_form(%{"key" => key}, as: :secret),
       secret_revision: socket.assigns.secret_revision + 1
     )}
  end

  def handle_event("delete_secret", %{"key" => key}, socket) do
    :ok = Settings.delete_secret(key)

    {:noreply,
     socket
     |> stream(:secrets, Settings.list_secrets(), reset: true)
     |> put_flash(:info, "Secret deleted")}
  end
end
