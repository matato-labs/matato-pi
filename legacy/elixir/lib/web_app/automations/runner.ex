defmodule WebApp.Automations.Runner do
  require Logger

  alias WebApp.Sessions
  alias WebApp.Automations.Record

  def run(%Record{} = automation) do
    case Sessions.run_automation(
           automation.agent_id,
           automation.session_id,
           automation.user_prompt
         ) do
      :ok ->
        Logger.info("Automation completed: #{automation.job_name}")

      {:error, reason} ->
        message = if is_binary(reason), do: reason, else: inspect(reason)
        Logger.error("Automation failed: #{automation.job_name}. Reason: #{message}")
        {:error, reason}
    end
  end
end
