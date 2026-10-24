defmodule WebApp.Sessions.RegistryTest do
  use ExUnit.Case, async: false

  alias WebApp.Sessions.{Registry, Store}

  test "derives the session name from its first prompt" do
    id = create_session("New session")
    prompt(id, "  fix   the login\nbug please right now")
    assert Store.get(id)["name"] == "fix the login bug please right"
    prompt(id, "Later prompt")
    assert Store.get(id)["name"] == "fix the login bug please right"
  end

  test "keeps custom session names" do
    id = create_session("My session")
    prompt(id, "fix the login bug")
    assert Store.get(id)["name"] == "My session"
  end

  test "keeps external session names" do
    id = create_session("New session", "extension")
    prompt(id, "fix the login bug")
    assert Store.get(id)["name"] == "New session"
  end

  test "ignores blank prompts" do
    id = create_session("New session")
    prompt(id, "   \n  ")
    assert Store.get(id)["name"] == "New session"
  end

  defp prompt(id, message) do
    GenServer.cast(Registry, {:prompt, id, message})
    _ = :sys.get_state(Registry)
  end

  defp create_session(name, source \\ "general") do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    {:ok, _session} = Store.create(%{id: id, name: name, status: "settled", source: source})
    on_exit(fn -> Store.delete(id) end)
    id
  end
end
