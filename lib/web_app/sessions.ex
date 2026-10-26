defmodule WebApp.Sessions do
  import Kernel, except: [apply: 2]

  use Boundary,
    top_level?: true,
    deps: [WebApp.Data, WebApp.Agents, WebApp.Settings, WebApp.PiPackage],
    exports: []

  alias WebApp.Sessions.{Agent, Catalog, Fanout, Registry, State, Store, Transcript}

  def child_specs do
    [
      {Elixir.Registry, keys: :unique, name: WebApp.Sessions.ProcessRegistry},
      {Elixir.Registry, keys: :duplicate, name: WebApp.Sessions.SubscriberRegistry},
      {DynamicSupervisor, strategy: :one_for_one, name: WebApp.Sessions.AgentSupervisor},
      WebApp.Sessions.Registry,
      WebApp.Sessions.TurnScanner
    ]
  end

  defdelegate list(), to: Registry
  defdelegate subscribe(), to: Registry, as: :subscribe
  defdelegate create_general(), to: Registry
  defdelegate create_general(options), to: Registry
  defdelegate list_for_agent(agent_id), to: Store
  defdelegate list_for_agent(agent_id, options), to: Store
  defdelegate update_metadata(id, attrs), to: Store
  defdelegate open(id), to: Registry
  defdelegate open(id, identity), to: Registry
  defdelegate stop(id), to: Registry
  defdelegate delete(id), to: Registry
  defdelegate run_automation(agent_id, name, prompt), to: WebApp.Sessions.Automation, as: :run

  @doc """
  Runs a durable automation turn, reusing the session and result for the same source key.
  Returns `{:ok, %{turn_id: id, session_id: id, result: assistant_message}}` or an error.
  Persist the source key before calling; reuse with different input or agent is rejected.
  """
  defdelegate run_automation_result(agent_id, name, prompt, source_key),
    to: WebApp.Sessions.Automation,
    as: :run_result

  defdelegate register_automation(name), to: Registry
  defdelegate complete_automation(id, status), to: Registry

  defdelegate register(attributes), to: Store
  defdelegate get(id), to: Store
  defdelegate load_automation_transcript(metadata), to: Transcript, as: :load
  defdelegate read_view(id), to: Transcript

  defdelegate snapshot(id), to: Agent
  defdelegate snapshot_with_sequence(id), to: Agent
  defdelegate command(id, command), to: Agent

  @doc """
  Durably admits `%{"message" => text}` with optional `"images"` and deduplicates the full
  input using `%{key: source_key, kind: source_kind}`. Text is limited to 100 KB;
  at most four base64 images (PNG/JPEG/GIF/WebP), totaling 14 MB encoded, are accepted.
  Each image requires `"data"` and `"mimeType"`; optional `"type"` must be `"image"`.
  Image-only input may use empty text. Pi receives the documented ImageContent format.
  """
  defdelegate enqueue_turn(id, input, source), to: WebApp.Sessions.Turns, as: :enqueue
  defdelegate turn_status(id), to: WebApp.Sessions.Turns, as: :status
  defdelegate turn_by_source(key), to: WebApp.Sessions.Turns, as: :by_source
  defdelegate latest_turn(id), to: WebApp.Sessions.Turns, as: :latest
  defdelegate cancel_turn(id), to: WebApp.Sessions.Turns, as: :cancel
  defdelegate retry_rejected_turn(id), to: WebApp.Sessions.Turns, as: :retry_rejected
  defdelegate available_models(), to: WebApp.Sessions.Models, as: :list
  defdelegate available_models(id, current), to: WebApp.Sessions.Models, as: :list
  defdelegate peer_context(id), to: Agent
  defdelegate respond(id, response), to: Agent

  defdelegate subscribe_agent(id), to: Fanout, as: :subscribe
  defdelegate unsubscribe_agent(id), to: Fanout, as: :unsubscribe

  defdelegate automation_groups(records, automations), to: Catalog
  defdelegate automation_runs(records, name), to: Catalog

  defdelegate clear_dialog(state), to: State
  defdelegate apply(state, event), to: State
  defdelegate partial_text(state), to: State
  defdelegate partial_thinking(state), to: State
end
