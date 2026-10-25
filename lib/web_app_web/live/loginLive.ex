defmodule WebAppWeb.LoginLive do
  use WebAppWeb, :live_view

  def mount(_params, _session, socket) do
    {:ok,
     assign(socket,
       page_title: "Sign in",
       current_scope: nil,
       form: to_form(%{}, as: :administrator)
     )}
  end

  def render(assigns) do
    ~H"""
    <Layouts.app flash={@flash} current_scope={@current_scope}>
      <main class="mx-auto max-w-sm px-6 py-20">
        <h1 class="mb-8 text-2xl font-semibold">Administrator sign in</h1>
        <.form for={@form} id="login-form" action="/login" method="post" class="space-y-5">
          <.input field={@form[:email]} type="email" label="Email" required autocomplete="username" />
          <.input
            field={@form[:password]}
            type="password"
            label="Password"
            required
            autocomplete="current-password"
          />
          <button
            id="login-submit"
            class="rounded bg-zinc-900 px-4 py-2 text-white transition hover:bg-zinc-700"
          >Sign in</button>
        </.form>
      </main>
    </Layouts.app>
    """
  end
end
