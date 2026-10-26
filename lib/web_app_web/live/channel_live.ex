defmodule WebAppWeb.ChannelLive do
  use WebAppWeb, :live_view

  alias WebApp.{Agents, Channels, Settings}

  @impl true
  def mount(_params, _session, socket) do
    {:ok,
     socket
     |> assign(page_title: "Channels", form: connection_form(), form_error: nil)
     |> load_options()
     |> refresh()}
  end

  @impl true
  def handle_event("refresh", _params, socket) do
    {:noreply, socket |> load_options() |> refresh()}
  end

  def handle_event("edit", %{"id" => id}, socket) do
    case Channels.status(id) do
      nil ->
        {:noreply, put_flash(socket, :error, "Connection no longer exists. Refresh the list.")}

      connection ->
        params =
          connection
          |> Map.take([
            :id,
            :label,
            :provider,
            :mode,
            :secret_ref,
            :agent_id,
            :enabled,
            :allowed_sender_ids,
            :allowed_destination_ids
          ])
          |> Map.new(fn {key, value} -> {Atom.to_string(key), value} end)
          |> Map.merge(
            Map.take(
              connection.config,
              ~w(webhook_secret_ref public_key native_actions native_role_ids native_member_ids)
            )
          )

        {:noreply, assign(socket, form: to_form(params, as: :connection), form_error: nil)}
    end
  end

  def handle_event("cancel_edit", _params, socket) do
    {:noreply, assign(socket, form: connection_form(), form_error: nil)}
  end

  def handle_event("configure", %{"connection" => params}, socket) do
    attrs =
      params
      |> Map.put("allowed_sender_ids", split_ids(params["allowed_sender_ids"]))
      |> Map.put("allowed_destination_ids", split_ids(params["allowed_destination_ids"]))
      |> Map.put("config", provider_config(params))

    if attrs["allowed_sender_ids"] == [] or attrs["allowed_destination_ids"] == [] do
      {:noreply, form_error(socket, params, "Add at least one exact sender and destination ID.")}
    else
      configure(socket, attrs, params)
    end
  end

  def handle_event(action, %{"id" => id}, socket) when action in ["connect", "disconnect"] do
    result = if action == "connect", do: Channels.connect(id), else: Channels.disconnect(id)

    socket =
      case result do
        :ok ->
          put_flash(socket, :info, "Request accepted. Check the reported connection health.")

        {:error, reason} ->
          put_flash(socket, :error, connection_error(reason))
      end

    {:noreply, refresh(socket)}
  end

  def handle_event("reset_binding", %{"id" => id, "epoch" => epoch}, socket) do
    socket =
      with {expected_epoch, ""} <- Integer.parse(epoch),
           {:ok, _binding} <- Channels.reset_binding(id, expected_epoch) do
        put_flash(socket, :info, "Binding reset. Future messages use the new binding generation.")
      else
        _ -> put_flash(socket, :error, "Binding could not be reset. Refresh and try again.")
      end

    {:noreply, refresh(socket)}
  end

  defp configure(socket, attrs, params) do
    case Channels.configure_connection(attrs) do
      {:ok, _connection} ->
        {:noreply,
         socket
         |> assign(form: connection_form(), form_error: nil)
         |> put_flash(:info, "Configuration saved. No live connection is implied.")
         |> refresh()}

      {:error, %Ecto.Changeset{} = changeset} ->
        {:noreply,
         socket
         |> assign(form: to_form(changeset, as: :connection))
         |> assign(form_error: "Configuration was not saved. Review the fields below.")}

      {:error, _reason} ->
        {:noreply,
         form_error(
           socket,
           params,
           "Configuration was not saved. Check the secret reference and provider settings."
         )}
    end
  end

  defp provider_config(params) do
    existing = if params["id"], do: Channels.status(params["id"])
    config = if existing, do: existing.config, else: %{}

    Map.merge(config, %{
      "webhook_secret_ref" => String.trim(params["webhook_secret_ref"] || ""),
      "public_key" => String.trim(params["public_key"] || ""),
      "native_actions" => split_ids(params["native_actions"]),
      "native_role_ids" => split_ids(params["native_role_ids"]),
      "native_member_ids" => split_ids(params["native_member_ids"])
    })
  end

  defp connection_error(:bot_identity_changed_requires_new_connection),
    do:
      "Connection request failed. These credentials belong to a different bot; create a new connection."

  defp connection_error(:bot_identity_already_connected),
    do: "Connection request failed. This bot already has an active connection."

  defp connection_error(:identity_verification_failed),
    do: "Connection request failed. Check the saved bot credential and provider access."

  defp connection_error(_reason),
    do: "Connection request failed. Review configuration and health before trying again."

  defp form_error(socket, params, message) do
    assign(socket, form: to_form(params, as: :connection), form_error: message)
  end

  defp connection_form do
    to_form(%{"provider" => "telegram", "mode" => "polling", "enabled" => false}, as: :connection)
  end

  defp split_ids(value), do: String.split(value || "", ~r/[\s,]+/, trim: true) |> Enum.uniq()

  defp load_options(socket) do
    assign(socket,
      secret_options: Enum.map(Settings.list_secrets(), &{&1.key, &1.key}),
      agent_options: Enum.map(Agents.list(), &{&1.name, &1.id})
    )
  end

  defp refresh(socket) do
    connections = Enum.map(Channels.list_connections(), &connection_health/1)

    socket
    |> stream(:connections, connections, reset: true)
    |> stream(:bindings, Channels.list_bindings(), reset: true)
    |> stream(:deliveries, Channels.list_deliveries(), reset: true)
  end

  defp connection_health(connection) do
    health = Channels.status(connection.id)

    connection
    |> Map.put(:health_available, not is_nil(health))
    |> Map.put(:missing_capabilities, Map.get(health || %{}, :missing_capabilities, []))
    |> Map.put(:restrictions, Map.get(health || %{}, :restrictions, []))
  end

  defp status_class("uncertain"), do: "text-warning"
  defp status_class(state) when state in ["failed", "blocked"], do: "text-error"
  defp status_class(state) when state in ["connected", "delivered", "sent"], do: "text-success"
  defp status_class(_state), do: "text-base-content/75"

  defp delivery_help("uncertain"),
    do: "Provider receipt is unknown. Do not resend blindly; it may already have arrived."

  defp delivery_help("failed"),
    do: "Delivery failed. Review the error before taking further action."

  defp delivery_help(_state), do: nil

  defp policy_text([]), do: "None — access blocked"
  defp policy_text(ids), do: Enum.join(ids, ", ")

  defp ids_value(value) when is_list(value), do: Enum.join(value, "\n")
  defp ids_value(value), do: value
end
