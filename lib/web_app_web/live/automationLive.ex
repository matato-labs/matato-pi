defmodule WebAppWeb.AutomationLive do
  use WebAppWeb, :live_view

  alias WebApp.{Agents, Automations, Sessions}
  alias WebApp.Automations.Record

  @page_size 10

  @impl true
  def mount(_params, _session, socket) do
    if connected?(socket) do
      Automations.subscribe()
      Sessions.subscribe()
      Agents.subscribe()
    end

    {:ok,
     assign(socket,
       automation_id: nil,
       automation: nil,
       assignment_form: nil,
       agents: Agents.list(),
       runs: [],
       run_count: 0,
       page: 1,
       page_count: 1,
       error: nil
     )}
  end

  @impl true
  def handle_params(%{"id" => id} = params, _uri, socket) do
    {:noreply,
     socket
     |> assign(automation_id: id, page: page_number(params["page"]))
     |> load_automation()}
  end

  @impl true
  def handle_info(:changed, socket), do: {:noreply, load_automation(socket)}

  def handle_info(:agents_changed, socket), do: {:noreply, assign(socket, agents: Agents.list())}

  @impl true
  def handle_event("assign_bot", %{"automation" => %{"agent_id" => value}}, socket) do
    case Automations.update(socket.assigns.automation.id, %{
           "agent_id" => if(value == "", do: nil, else: value)
         }) do
      {:ok, _automation} ->
        {:noreply, socket |> load_automation() |> put_flash(:info, "Bot assignment saved")}

      {:error, %Ecto.Changeset{} = changeset} ->
        {:noreply, assign(socket, assignment_form: to_form(changeset, as: :automation))}

      {:error, :not_found} ->
        {:noreply, load_automation(socket)}
    end
  end

  attr :form, Phoenix.HTML.Form, required: true
  attr :agents, :list, required: true

  defp bot_assignment(assigns) do
    ~H"""
    <.form for={@form} id="automation-assignment-form" phx-submit="assign_bot" class="mb-8 max-w-sm">
      <.input
        field={@form[:agent_id]}
        value={@form[:agent_id].value || ""}
        type="select"
        label="Bot"
        options={[{"Free (no bot)", ""} | Enum.map(@agents, &{&1.name, &1.id})]}
      />
      <p id="automation-assignment-help" class="mb-4 text-xs leading-relaxed text-base-content/55">
        A linked automation sends its prompt in a new bot session with the bot’s instructions.
        Explicit bot or automation model and thinking values override project defaults.
        Skill and daily-session settings apply only to free automations.
      </p>
      <button
        id="save-automation-assignment"
        type="submit"
        class="btn btn-primary btn-sm"
        phx-disable-with="Saving…"
      >
        Save assignment
      </button>
    </.form>
    """
  end

  def status_label("settled"), do: "Finished"

  def status_label(status)
      when status in ["starting", "working", "waiting_for_input", "retrying", "compacting"],
      do: "Working"

  def status_label(_status), do: "Failed"

  def status_class("settled"), do: "bg-success/10 text-success"

  def status_class(status)
      when status in ["starting", "working", "waiting_for_input", "retrying", "compacting"],
      do: "bg-warning/10 text-warning"

  def status_class(_status), do: "bg-error/10 text-error"

  def format_time(nil), do: "Not available"

  def format_time(timestamp) do
    case DateTime.from_iso8601(timestamp) do
      {:ok, datetime, _offset} -> Calendar.strftime(datetime, "%b %-d, %Y at %H:%M")
      _result -> timestamp
    end
  end

  def run_count_label(1), do: "1 run"
  def run_count_label(count), do: "#{count} runs"

  def page_path(id, 1), do: "/automations/#{id}"
  def page_path(id, page), do: "/automations/#{id}?page=#{page}"

  defp page_number(nil), do: 1

  defp page_number(value) do
    case Integer.parse(value) do
      {page, ""} when page > 0 -> page
      _result -> 1
    end
  end

  defp load_automation(socket) do
    with {id, ""} <- Integer.parse(socket.assigns.automation_id),
         %Record{} = automation <- Automations.get(id) do
      all_runs = Sessions.automation_runs(Sessions.list(), automation.job_name)
      run_count = length(all_runs)
      page_count = max(div(run_count + @page_size - 1, @page_size), 1)
      page = min(socket.assigns.page, page_count)
      runs = Enum.slice(all_runs, (page - 1) * @page_size, @page_size)

      assign(socket,
        page_title: "#{automation.job_name} · Automation",
        automation: automation,
        assignment_form:
          to_form(
            Ecto.Changeset.change({%{agent_id: automation.agent_id}, %{agent_id: :integer}}),
            as: :automation
          ),
        runs: runs,
        run_count: run_count,
        page: page,
        page_count: page_count,
        error: nil
      )
    else
      _result ->
        assign(socket,
          page_title: "Automation unavailable",
          automation: nil,
          runs: [],
          run_count: 0,
          page: 1,
          page_count: 1,
          error: "Automation not found"
        )
    end
  end
end
