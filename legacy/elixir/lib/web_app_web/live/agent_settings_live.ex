defmodule WebAppWeb.AgentSettingsLive do
  use WebAppWeb, :live_view

  alias WebApp.Agents
  alias WebApp.Agents.Profile

  @impl true
  def mount(_params, _session, socket) do
    if connected?(socket), do: Agents.subscribe()

    {:ok,
     assign(socket,
       page_title: "Agent settings",
       profiles: Agents.list(include_archived: true),
       profile: nil,
       form: nil
     )}
  end

  @impl true
  def handle_params(params, _uri, socket) do
    profile =
      if params["id"],
        do: WebAppWeb.ConversationNavigation.profile(params["id"]),
        else: %Profile{}

    case profile do
      nil ->
        {:noreply, socket |> put_flash(:error, "Agent not found") |> push_navigate(to: "/agents")}

      profile ->
        {:noreply, assign(socket, profile: profile, form: to_form(Agents.change(profile)))}
    end
  end

  @impl true
  def handle_event("validate", %{"profile" => attrs}, socket) do
    changeset = socket.assigns.profile |> Agents.change(attrs) |> Map.put(:action, :validate)
    {:noreply, assign(socket, form: to_form(changeset))}
  end

  def handle_event("save", %{"profile" => attrs}, socket) do
    result =
      if socket.assigns.profile.id,
        do: Agents.update(socket.assigns.profile, attrs),
        else: Agents.create(attrs)

    case result do
      {:ok, profile} ->
        {:noreply,
         socket |> put_flash(:info, "Agent saved") |> push_navigate(to: "/?agent=#{profile.id}")}

      {:error, changeset} ->
        {:noreply, assign(socket, form: to_form(changeset))}
    end
  end

  def handle_event("archive", _params, socket) do
    case Agents.archive(socket.assigns.profile) do
      {:ok, _profile} ->
        {:noreply,
         socket
         |> put_flash(:info, "Agent archived. Conversations are preserved.")
         |> push_navigate(to: "/agents")}

      {:error, _changeset} ->
        {:noreply, put_flash(socket, :error, "Agent could not be archived")}
    end
  end

  @impl true
  def handle_info(:agents_changed, socket),
    do: {:noreply, assign(socket, profiles: Agents.list(include_archived: true))}
end
