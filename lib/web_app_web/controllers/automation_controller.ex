defmodule WebAppWeb.AutomationController do
  use WebAppWeb, :controller

  alias WebApp.Automations
  alias WebApp.Automations.Record

  def index(conn, _params),
    do:
      json(conn, %{automations: Enum.map(Automations.list(conn.assigns.current_scope), &data/1)})

  def show(conn, %{"id" => id}) do
    with {:ok, automation_id} <- parse_id(id),
         %Record{} = automation <- Automations.get(automation_id, conn.assigns.current_scope) do
      json(conn, %{automation: data(automation)})
    else
      _ -> not_found(conn)
    end
  end

  def create(conn, params) do
    case Automations.create(params, conn.assigns.current_scope) do
      {:ok, automation} -> conn |> put_status(:created) |> json(%{automation: data(automation)})
      {:error, changeset} -> invalid(conn, changeset)
    end
  end

  def update(conn, %{"id" => id} = params) do
    case parse_id(id) do
      {:ok, automation_id} ->
        case Automations.update(
               automation_id,
               Map.delete(params, "id"),
               conn.assigns.current_scope
             ) do
          {:ok, automation} -> json(conn, %{automation: data(automation)})
          {:error, :not_found} -> not_found(conn)
          {:error, changeset} -> invalid(conn, changeset)
        end

      :error ->
        not_found(conn)
    end
  end

  def delete(conn, %{"id" => id}) do
    case parse_id(id) do
      {:ok, automation_id} ->
        case Automations.delete(automation_id, conn.assigns.current_scope) do
          {:ok, _automation} -> send_resp(conn, :no_content, "")
          {:error, :not_found} -> not_found(conn)
        end

      :error ->
        not_found(conn)
    end
  end

  defp parse_id(id) do
    case Integer.parse(id) do
      {value, ""} -> {:ok, value}
      _ -> :error
    end
  end

  defp data(automation) do
    Map.take(automation, [
      :id,
      :agent_id,
      :notification_binding_id,
      :job_name,
      :enabled,
      :schedule,
      :user_prompt,
      :can_overlap,
      :model,
      :thinking_level,
      :monitor,
      :use_skill
    ])
  end

  defp invalid(conn, changeset) do
    errors = Ecto.Changeset.traverse_errors(changeset, fn {message, _options} -> message end)
    conn |> put_status(:unprocessable_entity) |> json(%{errors: errors})
  end

  defp not_found(conn),
    do: conn |> put_status(:not_found) |> json(%{error: "Automation not found"})
end
