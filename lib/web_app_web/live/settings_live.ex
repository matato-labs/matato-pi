defmodule WebAppWeb.SettingsLive do
  use WebAppWeb, :live_view

  alias WebApp.{Sessions, Settings}

  @impl true
  def mount(_params, _session, socket) do
    configuration = Settings.get()

    {:ok,
     socket
     |> assign(
       page_title: "Project settings",
       section: "general",
       available_models: [],
       models_loading: connected?(socket),
       models_error: nil,
       configuration: configuration,
       secrets_configured: Settings.secrets_configured?(),
       secret_revision: 0,
       secret_form: to_form(%{}, as: :secret),
       form: to_form(Settings.change(configuration))
     )
     |> stream_configure(:secrets,
       dom_id: fn secret -> "secret-" <> Base.url_encode64(secret.key, padding: false) end
     )
     |> stream(:secrets, [])
     |> then(fn socket ->
       if connected?(socket),
         do: start_async(socket, :models, fn -> Sessions.available_models() end),
         else: socket
     end)}
  end

  @impl true
  def handle_params(params, _uri, socket) do
    section = if params["section"] == "secrets", do: "secrets", else: "general"
    configuration = Settings.get()

    socket =
      assign(socket,
        section: section,
        configuration: configuration,
        form: to_form(Settings.change(configuration))
      )

    socket =
      if section == "secrets",
        do: stream(socket, :secrets, Settings.list_secrets(), reset: true),
        else: socket

    {:noreply, socket}
  end

  @impl true
  def handle_async(:models, {:ok, {:ok, models}}, socket) do
    {:noreply, assign(socket, available_models: models, models_loading: false)}
  end

  def handle_async(:models, _result, socket) do
    {:noreply,
     assign(socket,
       models_loading: false,
       models_error: "Could not load available models from Pi."
     )}
  end

  defp model_options(models, current) do
    options =
      Enum.map(
        models,
        &{"#{&1["name"] || &1["id"]} (#{&1["provider"]})", "#{&1["provider"]}/#{&1["id"]}"}
      )

    options =
      if current && current != "" &&
           !Enum.any?(options, fn {_label, value} -> value == current end),
         do: [{current, current} | options],
         else: options

    [{"Pi default", ""} | options]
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
         |> assign(
           configuration: configuration,
           form: to_form(Settings.change(configuration))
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
        {:noreply, put_flash(socket, :error, "Configure the deployment encryption key first.")}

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
