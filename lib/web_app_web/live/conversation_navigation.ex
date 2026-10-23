defmodule WebAppWeb.ConversationNavigation do
  import Phoenix.Component
  import Phoenix.LiveView

  alias WebApp.{Agents, Sessions}

  def on_mount(:default, _params, _session, socket) do
    if connected?(socket), do: Agents.subscribe()

    socket =
      socket
      |> assign(
        agents: Agents.list(),
        selected_agent_id: nil,
        selected_agent: nil,
        conversation_search: "",
        show_archived: false,
        conversation_limit: 50,
        conversation_offset: 0,
        conversation_form: to_form(%{"search" => ""}, as: :conversations)
      )
      |> stream_configure(:conversations, dom_id: &"conversation-#{&1["id"]}")
      |> assign(conversation_count: 0)
      |> stream(:conversations, [])
      |> attach_hook(:conversation_events, :handle_event, &handle_event/3)
      |> attach_hook(:conversation_info, :handle_info, &handle_info/2)

    {:cont, socket}
  end

  def select(socket, id) do
    profile = profile(id)

    socket
    |> assign(
      selected_agent_id: profile && profile.id,
      selected_agent: profile,
      conversation_offset: 0
    )
    |> refresh()
  end

  def refresh(socket) do
    records =
      Sessions.list_for_agent(socket.assigns.selected_agent_id,
        search: socket.assigns.conversation_search,
        archived: socket.assigns.show_archived,
        limit: socket.assigns.conversation_limit + 1,
        offset: socket.assigns.conversation_offset
      )

    socket
    |> assign(conversation_count: length(records))
    |> stream(:conversations, Enum.take(records, socket.assigns.conversation_limit), reset: true)
  end

  def profile(nil), do: nil

  def profile(id) do
    case Integer.parse(to_string(id)) do
      {number, ""} when number > 0 -> Agents.get(number)
      _invalid -> nil
    end
  end

  def path(nil), do: "/"
  def path(id), do: "/?agent=#{id}"

  defp handle_event("search_conversations", %{"conversations" => %{"search" => search}}, socket) do
    {:halt,
     socket
     |> assign(
       conversation_search: search,
       conversation_offset: 0,
       conversation_form: to_form(%{"search" => search}, as: :conversations)
     )
     |> refresh()}
  end

  defp handle_event("toggle_archived", _params, socket) do
    {:halt,
     socket
     |> assign(show_archived: !socket.assigns.show_archived, conversation_offset: 0)
     |> refresh()}
  end

  defp handle_event("more_conversations", _params, socket) do
    {:halt,
     socket |> assign(conversation_offset: socket.assigns.conversation_offset + 50) |> refresh()}
  end

  defp handle_event("previous_conversations", _params, socket) do
    {:halt,
     socket
     |> assign(conversation_offset: max(socket.assigns.conversation_offset - 50, 0))
     |> refresh()}
  end

  defp handle_event(event, %{"id" => id}, socket)
       when event in ["pin_conversation", "archive_conversation", "read_conversation"] do
    record = Sessions.get(id)
    now = DateTime.utc_now() |> DateTime.to_iso8601()

    attrs =
      case event do
        "pin_conversation" -> %{pinned_at: if(record["pinned_at"], do: nil, else: now)}
        "archive_conversation" -> %{archived_at: if(record["archived_at"], do: nil, else: now)}
        "read_conversation" -> %{last_read_at: now}
      end

    case Sessions.update_metadata(id, attrs) do
      {:ok, _record} ->
        {:halt, refresh(socket)}

      {:error, _reason} ->
        {:halt, put_flash(socket, :error, "Conversation could not be updated. Try again.")}
    end
  end

  defp handle_event(_event, _params, socket), do: {:cont, socket}

  defp handle_info(:agents_changed, socket) do
    {:halt, socket |> assign(agents: Agents.list()) |> select(socket.assigns.selected_agent_id)}
  end

  defp handle_info(_message, socket), do: {:cont, socket}
end
