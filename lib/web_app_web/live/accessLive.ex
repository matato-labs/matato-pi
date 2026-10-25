defmodule WebAppWeb.AccessLive do
  use WebAppWeb, :live_view

  alias WebApp.Accounts

  def mount(_params, _session, socket) do
    {:ok,
     socket
     |> assign(
       page_title: "API access",
       form: to_form(%{}, as: :credential),
       raw_token: nil,
       scopes: Accounts.available_scopes()
     )
     |> refresh_tokens()}
  end

  def handle_event("create", %{"credential" => params}, socket) do
    case Accounts.create_api_token(
           socket.assigns.current_scope,
           params["name"] || "",
           params["scopes"] || []
         ) do
      {:ok, raw, _token} ->
        {:noreply, socket |> assign(:raw_token, raw) |> refresh_tokens()}

      {:error, _reason} ->
        {:noreply, put_flash(socket, :error, "Choose at least one permission.")}
    end
  end

  def handle_event("revoke", %{"id" => id}, socket) do
    :ok = Accounts.revoke_api_token(socket.assigns.current_scope, id)
    {:noreply, socket |> assign(:raw_token, nil) |> refresh_tokens()}
  end

  def handle_event("dismiss", _params, socket), do: {:noreply, assign(socket, :raw_token, nil)}

  defp refresh_tokens(socket) do
    stream(socket, :tokens, Accounts.list_api_tokens(socket.assigns.current_scope), reset: true)
  end

  def render(assigns) do
    ~H"""
    <Layouts.app flash={@flash} current_scope={@current_scope}>
      <WebAppWeb.SettingsComponents.shell id="api-access-settings" section="access">
        <section class="space-y-7">
          <div>
            <h2 class="text-xl font-semibold">API access</h2>
            <p class="mt-2 text-sm leading-6 text-base-content/75">
              Create a separate credential for each client. Grant only the permissions it needs.
            </p>
          </div>
          <section
            :if={@raw_token}
            id="new-credential"
            class="space-y-3 rounded border p-4"
            aria-live="polite"
          >
            <h2 class="font-semibold">Copy this token now. It will not be shown again.</h2>
            <code id="credential-secret" class="block break-all select-all">{@raw_token}</code>
            <button id="dismiss-token" phx-click="dismiss" class="underline">I have saved it</button>
          </section>
          <.form for={@form} id="credential-form" phx-submit="create" class="space-y-4">
            <.input field={@form[:name]} label="Credential name" required maxlength="100" />
            <fieldset class="space-y-2">
              <legend class="font-semibold">Permissions</legend>
              <label :for={scope <- @scopes} class="flex items-center gap-2">
                <input
                  id={"scope-#{scope}"}
                  type="checkbox"
                  name="credential[scopes][]"
                  value={scope}
                  class="size-4 accent-primary"
                />
                {scope}
              </label>
            </fieldset>
            <button
              id="create-credential"
              phx-disable-with="Creating…"
              class="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-content transition-colors hover:bg-primary/85 focus-visible:outline-2 focus-visible:outline-offset-4"
            >Create token</button>
          </.form>
          <section>
            <h2 class="mb-4 text-lg font-semibold">Active credentials</h2>
            <div id="credentials" phx-update="stream" class="space-y-4">
              <p id="credentials-empty" class="hidden only:block">No API credentials yet.</p>
              <div :for={{id, token} <- @streams.tokens} id={id} class="space-y-2 border-b pb-4">
                <p class="font-medium">{token.name}</p>
                <p class="text-sm">{Enum.join(token.scopes, ", ")}</p>
                <button
                  id={"revoke-token-#{token.id}"}
                  phx-click="revoke"
                  phx-value-id={token.id}
                  data-confirm="Revoke this credential? Connected clients will lose access."
                  class="rounded text-sm font-medium text-error underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4"
                >Revoke</button>
              </div>
            </div>
          </section>
        </section>
      </WebAppWeb.SettingsComponents.shell>
    </Layouts.app>
    """
  end
end
