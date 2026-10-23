defmodule WebAppWeb.SessionComponents do
  use Phoenix.Component

  import WebAppWeb.CoreComponents

  attr :workspace_groups, :list, required: true
  attr :automation_groups, :list, required: true
  attr :general_sessions, :list, default: []
  attr :session_id, :string, default: nil
  attr :delete_session_id, :string, default: nil
  attr :mobile_sidebar_open, :boolean, required: true
  attr :agent_navigation, :map, default: nil
  attr :conversations, Phoenix.LiveView.LiveStream, default: nil

  def sidebar(assigns) do
    ~H"""
    <aside
      id="session-sidebar"
      class={[
        "fixed inset-y-0 left-0 z-30 overflow-y-auto border-r border-base-content/10 bg-base-200 shadow-2xl transition-transform duration-200 ease-out lg:relative lg:z-auto lg:w-auto lg:translate-x-0 lg:shadow-none",
        if(@agent_navigation, do: "w-[min(21rem,100vw)] pl-16", else: "w-72"),
        !@mobile_sidebar_open && "-translate-x-full"
      ]}
    >
      <.agent_rail :if={@agent_navigation} navigation={@agent_navigation} />
      <div class="flex items-center justify-between gap-3 px-5 py-5">
        <div class="flex items-center gap-3">
          <div class="grid size-8 place-items-center rounded-lg bg-primary text-primary-content">
            <.icon name="hero-command-line" class="size-4" />
          </div>
          <p class="text-sm font-semibold tracking-tight">
            {if @agent_navigation && @agent_navigation.selected_agent,
              do: @agent_navigation.selected_agent.name,
              else: "Matato Agent"}
          </p>
        </div>
        <button
          type="button"
          phx-click="close_mobile_sidebar"
          class="grid size-8 place-items-center rounded-md text-base-content/50 transition-colors hover:bg-base-content/8 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:hidden"
          aria-label="Close menu"
        >
          <.icon name="hero-x-mark" class="size-4" />
        </button>
      </div>

      <div class="border-t border-base-content/10 px-3 py-4">
        <div class="mb-2 flex items-center justify-between px-2">
          <h2 class="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-base-content/45">
            Sessions
          </h2>
          <button
            type="button"
            phx-click="start_general"
            aria-label="New session"
            disabled={
              @agent_navigation && @agent_navigation.selected_agent &&
                (!@agent_navigation.selected_agent.enabled ||
                   @agent_navigation.selected_agent.archived_at != nil)
            }
            class="rounded-md p-1 text-base-content/45 hover:text-base-content focus-visible:outline-2 focus-visible:outline-primary"
          ><.icon name="hero-plus" class="size-4" /></button>
        </div>
        <.conversation_list
          :if={@agent_navigation}
          navigation={@agent_navigation}
          conversations={@conversations}
          session_id={@session_id}
        />
        <nav :if={!@agent_navigation} id="general-sessions" class="space-y-0.5" aria-label="Sessions">
          <.session_row
            :for={session <- @general_sessions}
            session={session}
            selected={session.id == @session_id}
            delete_session_id={@delete_session_id}
          />
          <p :if={@general_sessions == []} class="px-2 py-1 text-xs text-base-content/40">
            No sessions yet.
          </p>
        </nav>

        <div class="mt-5 border-t border-base-content/10 pt-4">
          <div class="mb-2 flex items-center justify-between px-2">
            <h2 class="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-base-content/45">
              Workspace
            </h2>
            <.link
              navigate={
                WebAppWeb.WorkspaceNavigation.path(
                  @agent_navigation && @agent_navigation.selected_agent_id
                )
              }
              class="rounded-md p-1 text-base-content/45 transition-colors hover:bg-base-content/5 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              aria-label="New workspace session"
            >
              <.icon name="hero-plus" class="size-4" />
            </.link>
          </div>

          <nav
            :if={!@agent_navigation}
            id="workspace-session-groups"
            class="space-y-1.5"
            aria-label="Workspace agent sessions"
          >
            <.session_group
              :for={group <- visible_groups(@workspace_groups)}
              group={group}
              prefix="workspace"
              session_id={@session_id}
              delete_session_id={@delete_session_id}
            />
            <p
              :if={visible_groups(@workspace_groups) == []}
              class="px-2 py-3 text-xs leading-5 text-base-content/40"
            >
              No sessions yet.
            </p>
          </nav>
        </div>

        <div class="mt-5 border-t border-base-content/10 pt-4">
          <h2 class="mb-2 px-2 text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-base-content/45">
            Automations
          </h2>
          <nav id="automation-session-groups" class="space-y-0.5" aria-label="Automations">
            <.automation_row :for={automation <- @automation_groups} automation={automation} />
            <p
              :if={@automation_groups == []}
              class="px-2 py-1 text-xs leading-5 text-base-content/40"
            >
              No enabled automations.
            </p>
          </nav>
        </div>
      </div>
    </aside>
    """
  end

  attr :navigation, :map, required: true

  defp agent_rail(assigns) do
    ~H"""
    <nav
      id="agent-rail"
      aria-label="Agents"
      class="absolute inset-y-0 left-0 flex w-16 flex-col items-center gap-3 border-r border-base-content/10 bg-base-300 py-4"
    >
      <.link
        id="unassigned-agent"
        navigate="/"
        aria-label="Unassigned conversations"
        title="Unassigned conversations"
        aria-current={if !@navigation.selected_agent_id, do: "page"}
        class={["agent-avatar", !@navigation.selected_agent_id && "agent-avatar-selected"]}
      >
        <.icon name="hero-chat-bubble-left-right" class="size-5" />
      </.link>
      <div class="h-px w-7 bg-base-content/10" />
      <.link
        :for={agent <- @navigation.agents}
        id={"select-agent-#{agent.id}"}
        navigate={"/?agent=#{agent.id}"}
        aria-label={agent.name}
        title={agent.name}
        aria-current={if agent.id == @navigation.selected_agent_id, do: "page"}
        class={["agent-avatar", agent.id == @navigation.selected_agent_id && "agent-avatar-selected"]}
      >
        {agent_initials(agent)}
      </.link>
      <.link
        id="create-agent-link"
        navigate="/agents/new"
        aria-label="Create agent"
        title="Create agent"
        class="agent-avatar"
      ><.icon name="hero-plus" class="size-5" /></.link>
      <.link
        id="agent-settings-link"
        navigate={
          if @navigation.selected_agent_id,
            do: "/agents/#{@navigation.selected_agent_id}/edit",
            else: "/agents"
        }
        aria-label="Agent settings"
        title="Agent settings"
        class="agent-avatar mt-auto"
      ><.icon name="hero-cog-6-tooth" class="size-5" /></.link>
    </nav>
    """
  end

  defp agent_initials(%{avatar_ref: initials}) when is_binary(initials),
    do: String.upcase(initials)

  defp agent_initials(%{name: name}),
    do:
      name |> String.split() |> Enum.take(2) |> Enum.map_join(&String.first/1) |> String.upcase()

  attr :navigation, :map, required: true
  attr :conversations, Phoenix.LiveView.LiveStream, required: true
  attr :session_id, :string, default: nil

  defp conversation_list(assigns) do
    ~H"""
    <div id="conversation-navigation">
      <.form
        for={@navigation.conversation_form}
        id="conversation-search"
        phx-change="search_conversations"
        phx-submit="search_conversations"
      >
        <.input
          field={@navigation.conversation_form[:search]}
          type="search"
          label="Search conversations"
          phx-debounce="250"
        />
      </.form>
      <div class="mb-3 flex items-center justify-between">
        <span class="text-xs text-base-content/65">{if @navigation.show_archived,
          do: "Archived",
          else: "Conversations"}</span>
        <button
          id="toggle-archived"
          type="button"
          phx-click="toggle_archived"
          aria-pressed={to_string(@navigation.show_archived)}
          class="rounded p-1 text-xs text-base-content/70 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
        >{if @navigation.show_archived, do: "Show active", else: "Show archived"}</button>
      </div>
      <div id="conversations" phx-update="stream" class="space-y-1">
        <p
          id="conversations-empty"
          class="hidden px-2 py-3 text-xs leading-5 text-base-content/65 only:block"
        >
          No conversations here. Start a new one or change your search.
        </p>
        <div
          :for={{dom_id, conversation} <- @conversations}
          id={dom_id}
          class={[
            "group rounded-lg px-2 py-2",
            if(conversation["id"] == @session_id,
              do: "bg-primary/10",
              else: "hover:bg-base-content/5"
            )
          ]}
        >
          <.link
            navigate={"/sessions/#{conversation["id"]}"}
            class="flex items-center gap-2 rounded text-sm focus-visible:outline-2 focus-visible:outline-primary"
          >
            <.icon
              :if={conversation["pinned_at"]}
              name="hero-bookmark"
              class="size-3 shrink-0 text-primary"
            />
            <span
              :if={unread?(conversation)}
              class="size-1.5 shrink-0 rounded-full bg-primary"
              aria-label="Unread"
            />
            <span class="truncate">{conversation["name"] || "Untitled conversation"}</span>
          </.link>
          <div class="mt-1 flex items-center gap-1">
            <button
              id={"pin-conversation-#{conversation["id"]}"}
              type="button"
              phx-click="pin_conversation"
              phx-value-id={conversation["id"]}
              aria-label={
                if conversation["pinned_at"], do: "Unpin conversation", else: "Pin conversation"
              }
              class="conversation-action"
            ><.icon name="hero-bookmark" class="size-3.5" /></button>
            <button
              id={"archive-conversation-#{conversation["id"]}"}
              type="button"
              phx-click="archive_conversation"
              phx-value-id={conversation["id"]}
              aria-label={
                if conversation["archived_at"],
                  do: "Restore conversation",
                  else: "Archive conversation"
              }
              class="conversation-action"
            ><.icon
              name={
                if conversation["archived_at"], do: "hero-arrow-uturn-left", else: "hero-archive-box"
              }
              class="size-3.5"
            /></button>
            <button
              :if={unread?(conversation)}
              id={"read-conversation-#{conversation["id"]}"}
              type="button"
              phx-click="read_conversation"
              phx-value-id={conversation["id"]}
              aria-label="Mark as read"
              class="conversation-action"
            ><.icon name="hero-check" class="size-3.5" /></button>
          </div>
        </div>
      </div>
      <nav aria-label="Conversation pages" class="mt-3 flex items-center justify-between gap-2">
        <button
          id="previous-conversations"
          type="button"
          phx-click="previous_conversations"
          disabled={@navigation.conversation_offset == 0}
          class="btn btn-ghost btn-sm"
        >Previous</button>
        <span class="text-xs tabular-nums text-base-content/65">{div(
          @navigation.conversation_offset,
          50
        ) + 1}</span>
        <button
          id="more-conversations"
          type="button"
          phx-click="more_conversations"
          disabled={@navigation.conversation_count <= @navigation.conversation_limit}
          class="btn btn-ghost btn-sm"
        >Next</button>
      </nav>
    </div>
    """
  end

  defp unread?(conversation) do
    activity = conversation["last_activity_at"]
    read = conversation["last_read_at"]
    activity != nil && (read == nil || activity > read)
  end

  defp visible_groups(groups), do: Enum.reject(groups, &(&1.key == :others))

  attr :group, :map, required: true
  attr :prefix, :string, required: true
  attr :session_id, :string, default: nil
  attr :delete_session_id, :string, default: nil

  defp session_group(assigns) do
    ~H"""
    <details id={"#{@prefix}-session-group-#{@group.key}"} open class="group">
      <summary class="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 text-xs font-semibold text-base-content/55 transition-colors hover:bg-base-content/5 hover:text-base-content focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <.icon
          name="hero-chevron-right"
          class="size-3 shrink-0 transition-transform group-open:rotate-90"
        />
        <span class="truncate">{@group.label}</span>
      </summary>
      <div class="mt-0.5 space-y-0.5 pl-2">
        <.session_row
          :for={session <- @group.sessions}
          session={session}
          selected={session.id == @session_id}
          delete_session_id={@delete_session_id}
        />
      </div>
    </details>
    """
  end

  attr :automation, :map, required: true

  defp automation_row(assigns) do
    ~H"""
    <.link
      id={"automation-#{@automation.id}"}
      navigate={"/automations/#{@automation.id}"}
      class={session_row_class(false)}
    >
      <span class="min-w-0 flex-1 truncate">{@automation.label}</span>
      <span class="shrink-0 text-[0.65rem] font-normal text-base-content/40">
        {automation_count_summary(@automation)}
      </span>
    </.link>
    """
  end

  attr :chat_name, :string, default: nil
  attr :mobile_sidebar_open, :boolean, required: true

  def chat_header(assigns) do
    ~H"""
    <header
      id="chat-header"
      class="fixed inset-x-0 top-0 z-10 flex min-h-16 shrink-0 items-center gap-3 border-b border-base-content/10 bg-base-300 px-5 lg:static lg:px-8"
    >
      <button
        id="mobile-menu-button"
        type="button"
        phx-click="toggle_mobile_sidebar"
        class="grid size-9 place-items-center rounded-md text-base-content/65 transition-colors hover:bg-base-content/8 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:hidden"
        aria-controls="session-sidebar"
        aria-expanded={to_string(@mobile_sidebar_open)}
        aria-label={if @mobile_sidebar_open, do: "Close menu", else: "Open menu"}
      >
        <.icon name="hero-bars-3" class="size-5" />
      </button>
      <div class="flex min-w-0 items-center gap-2">
        <h1 class="truncate text-sm font-semibold tracking-tight">{@chat_name || "Matato Agent"}</h1>
      </div>
    </header>
    """
  end

  attr :mobile_sidebar_open, :boolean, required: true

  def mobile_header(assigns) do
    ~H"""
    <header class="flex min-h-16 shrink-0 items-center gap-3 border-b border-base-content/10 px-5 lg:hidden">
      <button
        id="mobile-menu-button"
        type="button"
        phx-click="toggle_mobile_sidebar"
        class="grid size-9 place-items-center rounded-md text-base-content/65 transition-colors hover:bg-base-content/8 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        aria-controls="session-sidebar"
        aria-expanded={to_string(@mobile_sidebar_open)}
        aria-label={if @mobile_sidebar_open, do: "Close menu", else: "Open menu"}
      >
        <.icon name="hero-bars-3" class="size-5" />
      </button>
      <p class="text-sm font-semibold tracking-tight">Matato Agent</p>
    </header>
    """
  end

  attr :session, :map, required: true
  attr :selected, :boolean, required: true
  attr :delete_session_id, :string, default: nil

  defp session_row(assigns) do
    ~H"""
    <div id={"session-#{@session.id}"} class={session_row_class(@selected)}>
      <.link
        :if={@session.source != "extension"}
        navigate={"/sessions/#{@session.id}"}
        class="flex min-w-0 flex-1 items-center gap-2"
      >
        <.session_row_content session={@session} />
      </.link>
      <.session_row_content :if={@session.source == "extension"} session={@session} />
      <.inline_delete_button
        :if={@session.source != "extension"}
        id={@session.id}
        label={@session.title}
        item_type="session"
        confirming?={@delete_session_id == @session.id}
      />
    </div>
    """
  end

  attr :id, :string, required: true
  attr :label, :string, required: true
  attr :item_type, :string, required: true
  attr :confirming?, :boolean, required: true

  defp inline_delete_button(assigns) do
    ~H"""
    <button
      :if={!@confirming?}
      id={"delete-#{@item_type}-#{@id}"}
      type="button"
      phx-click={"confirm_delete_#{@item_type}"}
      phx-value-id={@id}
      class="grid size-7 shrink-0 place-items-center rounded-md text-base-content/35 transition-colors hover:bg-error/10 hover:text-error focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      aria-label={"Delete #{@label}"}
    >
      <.icon name="hero-trash" class="size-3.5" />
    </button>
    <button
      :if={@confirming?}
      id={"confirm-delete-#{@item_type}-#{@id}"}
      type="button"
      phx-click={"delete_#{@item_type}"}
      phx-value-id={@id}
      class="grid size-7 shrink-0 place-items-center rounded-md bg-error/15 text-error transition-colors hover:bg-error/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      aria-label={"Confirm deletion of #{@label}"}
    >
      <.icon name="hero-check" class="size-3.5" />
    </button>
    """
  end

  attr :session, :map, required: true

  defp session_row_content(assigns) do
    ~H"""
    <span class={["size-1.5 shrink-0 rounded-full", status_color(@session.status)]}></span>
    <span class="min-w-0 flex-1 truncate">{@session.title}</span>
    <span
      :if={@session.source not in ["web", "general"]}
      class="rounded bg-base-content/8 px-1 py-0.5 text-[0.6rem] font-medium uppercase tracking-wide text-base-content/45"
    >
      {@session.source}
    </span>
    <span class="sr-only">{status_label(@session.status)}</span>
    """
  end

  def status_label("settled"), do: "Finished"
  def status_label("waiting_for_input"), do: "Working"

  def status_label(status) when status in ["starting", "working", "retrying", "compacting"],
    do: "Working"

  def status_label(status), do: status |> String.replace("_", " ") |> String.capitalize()

  def status_color(status) when status in ["starting", "working", "retrying", "compacting"],
    do: "bg-warning"

  def status_color(status) when status in ["interrupted", "failed"], do: "bg-error"

  def status_color(status) when status in ["stopped", "waiting_for_input"],
    do: "bg-base-content/35"

  def status_color("settled"), do: "bg-success/70"
  def status_color(_status), do: "bg-base-content/35"

  defp automation_count_summary(%{count: 0}), do: "No runs"

  defp automation_count_summary(group) do
    counts = Map.get(group, :status_counts, %{})

    [
      count_label(counts[:working], "working"),
      count_label(counts[:finished], "finished"),
      count_label(counts[:failed], "failed")
    ]
    |> Enum.reject(&is_nil/1)
    |> Enum.join(" · ")
  end

  defp count_label(nil, _label), do: nil
  defp count_label(0, _label), do: nil
  defp count_label(count, label), do: "#{count} #{label}"

  defp session_row_class(selected) do
    [
      "flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors",
      selected && "bg-base-content/8 text-base-content",
      !selected && "text-base-content/55 hover:bg-base-content/5 hover:text-base-content/80"
    ]
  end
end
