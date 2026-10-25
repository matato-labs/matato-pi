defmodule WebAppWeb.SettingsComponents do
  use WebAppWeb, :html

  attr :id, :string, required: true
  attr :section, :string, required: true
  attr :guard, :string, default: nil
  attr :unsaved, :boolean, default: false
  slot :inner_block, required: true

  def shell(assigns) do
    ~H"""
    <main
      id={@id}
      phx-hook={@guard}
      data-unsaved={to_string(@unsaved)}
      class="min-h-screen bg-base-300 px-5 py-8 text-base-content sm:px-10"
    >
      <div class="mx-auto max-w-5xl">
        <header class="mb-10 flex items-center justify-between gap-4">
          <div>
            <.link
              id="settings-back"
              navigate="/"
              class="inline-flex items-center gap-2 text-sm text-base-content/75 transition-colors hover:text-base-content"
            >
              <.icon name="hero-arrow-left" class="size-4" /> Conversations
            </.link>
            <h1 class="mt-5 text-3xl font-semibold tracking-tight">Settings</h1>
            <p class="mt-2 text-sm text-base-content/75">
              Project defaults and private credentials, managed in one place.
            </p>
          </div>
          <.link
            id="settings-sign-out"
            href="/logout"
            method="delete"
            class="rounded-lg border border-base-content/20 px-4 py-2 text-sm font-medium transition-colors hover:bg-base-content/10 focus-visible:outline-2 focus-visible:outline-offset-4"
          >Sign out</.link>
        </header>
        <div class="grid gap-10 md:grid-cols-[minmax(0,1fr)_12rem]">
          <nav
            id="settings-navigation"
            aria-label="Settings"
            class="flex flex-wrap gap-2 border-b border-base-content/15 pb-4 md:order-2 md:sticky md:top-8 md:flex-col md:self-start md:border-b-0 md:border-l md:pb-0 md:pl-5"
          >
            <.link
              :for={
                {section, label} <- [
                  {"general", "General"},
                  {"secrets", "Secrets"},
                  {"access", "API access"}
                ]
              }
              id={"settings-nav-#{section}"}
              navigate={if section == "access" or @section == "access", do: settings_path(section)}
              patch={if section != "access" and @section != "access", do: settings_path(section)}
              aria-current={if @section == section, do: "page"}
              class={[
                "rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-4",
                if(@section == section,
                  do: "bg-base-content/10 text-base-content",
                  else: "text-base-content/75 hover:bg-base-content/5 hover:text-base-content"
                )
              ]}
            >{label}</.link>
          </nav>
          <div class="min-w-0 md:order-1">{render_slot(@inner_block)}</div>
        </div>
      </div>
    </main>
    """
  end

  defp settings_path("access"), do: "/settings/access"
  defp settings_path(section), do: "/settings?section=#{section}"
end
