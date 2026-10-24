defmodule WebApp.AgentsTest do
  use ExUnit.Case, async: false
  alias WebApp.Agents
  alias WebApp.Agents.Profile
  alias WebApp.Data.Repo

  setup do
    key = "test-#{System.unique_integer([:positive])}"

    on_exit(fn ->
      import Ecto.Query
      Repo.delete_all(from(p in Profile, where: p.key == ^key))
    end)

    %{key: key}
  end

  test "profile lifecycle broadcasts and archive retains identity", %{key: key} do
    Agents.subscribe()
    assert {:ok, profile} = Agents.create(%{key: key, name: "Support"})
    assert_receive :agents_changed
    assert is_nil(profile.model)
    assert {:error, changeset} = Agents.update(profile, %{key: key <> "-new"})
    assert changeset.errors[:key]
    assert {:error, changeset} = Agents.create(%{key: key, name: "Duplicate"})
    assert changeset.errors[:key]

    assert {:ok, profile} =
             Agents.update(profile, %{model: " exact/model "})

    assert profile.model == "exact/model"
    assert Agents.get(profile.id).model == "exact/model"
    assert {:ok, archived} = Agents.archive(profile)
    assert archived.id == profile.id
    refute archived.enabled
    assert archived.archived_at
    assert {:error, changeset} = Agents.update(archived, %{enabled: true})
    assert changeset.errors[:enabled]
    refute Enum.any?(Agents.list(), &(&1.id == profile.id))
    assert Enum.any?(Agents.list(include_archived: true), &(&1.id == profile.id))
  end

  test "a stale settings form cannot enable an archived profile", %{key: key} do
    {:ok, stale} = Agents.create(%{key: key, name: "Stale settings", enabled: false})
    {:ok, _archived} = Agents.archive(stale)

    assert {:error, changeset} = Agents.update(stale, %{enabled: true})
    assert changeset.errors[:enabled]
    current = Agents.get(stale.id)
    assert current.archived_at
    refute current.enabled
  end

  test "archiving a stale disabled profile also disables its current row", %{key: key} do
    {:ok, stale} = Agents.create(%{key: key, name: "Stale archive", enabled: false})
    {:ok, _enabled} = Agents.update(stale, %{enabled: true})

    assert {:ok, archived} = Agents.archive(stale)
    assert archived.archived_at
    current = Agents.get(stale.id)
    assert current.archived_at
    refute current.enabled
  end

  test "trims profile identifiers without changing instructions", %{key: key} do
    assert {:ok, profile} =
             Agents.create(%{
               key: " #{key} ",
               name: " Support ",
               model: "  ",
               instructions: "  Keep spacing\n"
             })

    assert profile.key == key
    assert profile.name == "Support"
    assert profile.model == nil
    assert profile.instructions == "  Keep spacing\n"
  end

  test "validates model identifiers and byte limits", %{key: key} do
    profile = %Profile{}

    for attrs <- [
          %{model: String.duplicate("x", 241)},
          %{thinking_level: "invented"},
          %{name: String.duplicate("x", 121)},
          %{avatar_ref: "https://example.com/avatar"},
          %{avatar_ref: "ABCD"},
          %{instructions: String.duplicate("é", 32_769)}
        ] do
      refute Agents.change(profile, Map.merge(%{key: key, name: "Valid"}, attrs)).valid?
    end

    assert Agents.change(profile, %{
             key: key,
             name: "Valid",
             model: "",
             instructions: String.duplicate("é", 32_768)
           }).valid?

    for model <- ["model", "provider/model"] do
      assert Agents.change(profile, %{key: key, name: "Valid", model: model}).valid?
    end

    for level <- ~w(off minimal low medium high xhigh max) do
      assert Agents.change(profile, %{key: key, name: "Valid", thinking_level: level}).valid?
    end
  end
end
