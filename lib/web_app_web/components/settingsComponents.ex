defmodule WebAppWeb.SettingsComponents do
  use WebAppWeb, :html

  attr :id, :string, required: true
  attr :section, :string, required: true
  slot :inner_block, required: true

  def shell(assigns) do
    ~H"""
    <main
      id={@id}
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
          </div>
          <.link
            id="settings-sign-out"
            href="/logout"
            method="delete"
            class="rounded-lg border border-base-content/20 px-4 py-2 text-sm font-medium transition-colors hover:bg-base-content/10 focus-visible:outline-2 focus-visible:outline-offset-4"
          >Sign out</.link>
        </header>
        <div class="grid gap-10 md:grid-cols-[12rem_minmax(0,1fr)]">
          <nav
            id="settings-navigation"
            aria-label="Settings"
            class="flex flex-wrap gap-2 border-b border-base-content/15 pb-4 md:sticky md:top-8 md:flex-col md:self-start md:border-b-0 md:border-r md:pb-0 md:pr-5"
          >
            <.link
              :for={
                {section, label} <- [
                  {"general", "Settings"},
                  {"access", "Integrations"},
                  {"channels", "Channels"},
                  {"secrets", "Secrets"}
                ]
              }
              id={"settings-nav-#{section}"}
              navigate={if separate_page?(section, @section), do: settings_path(section)}
              patch={if !separate_page?(section, @section), do: settings_path(section)}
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
          <div class="min-w-0">{render_slot(@inner_block)}</div>
        </div>
      </div>
    </main>
    """
  end

  defp separate_page?(section, current),
    do: section in ["access", "channels"] or current in ["access", "channels"]

  defp settings_path("channels"), do: "/settings/channels"
  defp settings_path("access"), do: "/settings/access"
  defp settings_path(section), do: "/settings?section=#{section}"
end
