defmodule WebApp.Automations.Runner do
  require Logger

  alias WebApp.{Execution, Sessions}
  alias WebApp.Automations.{Record, Notifications}

  def run(%Record{notification_binding_id: nil} = automation), do: execute(automation)

  def run(%Record{} = automation) do
    with {:ok, intent} <- Notifications.begin(automation) do
      Notifications.complete(intent, execute_notification(automation, intent))
    end
  end

  defp execute_notification(automation, intent) do
    if automation.agent_id do
      runtime = Application.get_env(:web_app, :automation_runtime, Sessions)

      case runtime.run_automation_result(
             automation.agent_id,
             automation.job_name,
             automation.user_prompt,
             intent.source_key
           ) do
        {:ok, %{result: result}} -> {:ok, result}
        {:error, reason} -> {:uncertain, reason}
      end
    else
      execute(automation)
    end
  rescue
    error -> {:uncertain, Exception.message(error)}
  catch
    kind, reason -> {:uncertain, {kind, reason}}
  end

  defp execute(%Record{agent_id: agent_id} = automation) when not is_nil(agent_id) do
    case Sessions.run_automation(agent_id, automation.job_name, automation.user_prompt) do
      :ok -> Logger.info("Automation completed: #{automation.job_name}")
      {:error, reason} -> failure(automation, reason)
    end
  end

  defp execute(%Record{} = automation) do
    Logger.debug("Automation started: #{automation.job_name}")
    skill_name = if automation.use_skill, do: automation.job_name, else: nil

    case Execution.prepare(skill_name) do
      :skip ->
        Logger.debug("Automation skipped: #{automation.job_name} (pre-script returned no work)")
        {:error, :skipped}

      {:ok, prepared} ->
        run_automation(automation, skill_name, prepared)

      {:error, reason} ->
        failure(automation, reason)
    end
  end

  defp run_automation(automation, skill_name, prepared) do
    Logger.info("Automation agent started: #{automation.job_name}")
    monitor = register_automation(automation)

    options = %{
      name: automation.job_name,
      prompt: automation.user_prompt,
      skill_name: skill_name,
      model: automation.model,
      thinking_level: automation.thinking_level,
      session_args: session_args(monitor)
    }

    result = Execution.run(options, prepared)
    finish_automation_monitor(monitor, result)

    case result do
      {:ok, _response} -> Logger.info("Automation completed: #{automation.job_name}")
      {:error, reason} -> failure(automation, reason)
    end

    result
  end

  defp failure(automation, reason) do
    message = if is_binary(reason), do: reason, else: inspect(reason)
    Logger.error("Automation failed: #{automation.job_name}. Reason: #{message}")
    {:error, reason}
  end

  defp register_automation(%{monitor: false}), do: nil

  defp register_automation(automation) do
    case Sessions.register_automation(automation.job_name) do
      {:ok, id} ->
        id

      {:error, reason} ->
        Logger.warning("Could not monitor #{automation.job_name}: #{reason}")
        nil
    end
  end

  defp finish_automation_monitor(nil, _result), do: :ok

  defp finish_automation_monitor(%{id: id}, {:ok, _}),
    do: Sessions.complete_automation(id, :settled)

  defp finish_automation_monitor(%{id: id}, {:error, _}),
    do: Sessions.complete_automation(id, :failed)

  defp session_args(%{session_file: file}), do: ["--session", file]
  defp session_args(nil), do: []
end
