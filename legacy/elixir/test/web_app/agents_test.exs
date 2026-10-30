defmodule WebApp.AgentsTest do
  use ExUnit.Case, async: false
  alias WebApp.Agents
  alias WebApp.Agents.Profile
  alias WebApp.Data.Repo

  setup do
    ids = Repo.all(Profile) |> Enum.map(& &1.id)

    on_exit(fn ->
      import Ecto.Query
      Repo.delete_all(from(p in Profile, where: p.id not in ^ids))
    end)

    %{name: "Test #{System.unique_integer([:positive])}"}
  end

  test "profile lifecycle broadcasts and archive retains identity", %{name: name} do
    Agents.subscribe()
    assert {:ok, profile} = Agents.create(%{name: name, avatar_ref: "AB"})
    assert_receive :agents_changed
    assert is_nil(profile.model)
    assert %DateTime{} = profile.inserted_at
    assert %DateTime{} = profile.updated_at

    assert {:ok, updated} = Agents.update(profile, %{model: " exact/model "})
    assert updated.model == "exact/model"
    assert updated.inserted_at == profile.inserted_at
    assert Agents.get(profile.id).model == "exact/model"
    assert {:ok, archived} = Agents.archive(updated)
    assert archived.id == profile.id
    assert archived.avatar_ref == "AB"
    assert archived.inserted_at == profile.inserted_at
    assert archived.archived_at
    refute Enum.any?(Agents.list(), &(&1.id == profile.id))
    assert Enum.any?(Agents.list(include_archived: true), &(&1.id == profile.id))
  end

  test "a stale settings update preserves archived_at", %{name: name} do
    {:ok, stale} = Agents.create(%{name: name})
    {:ok, archived} = Agents.archive(stale)

    assert {:ok, _updated} = Agents.update(stale, %{instructions: "Saved from a stale form"})
    current = Agents.get(stale.id)
    assert current.archived_at == archived.archived_at
    assert current.instructions == "Saved from a stale form"
    refute Enum.any?(Agents.list(), &(&1.id == stale.id))
  end

  test "archiving a stale profile preserves newer settings", %{name: name} do
    {:ok, stale} = Agents.create(%{name: name})
    {:ok, updated} = Agents.update(stale, %{instructions: "Newer settings"})

    assert {:ok, archived} = Agents.archive(stale)
    assert archived.archived_at
    current = Agents.get(stale.id)
    assert current.archived_at == archived.archived_at
    assert current.instructions == updated.instructions
  end

  test "rejects duplicate creation after trimming but keeps names case-sensitive", %{name: name} do
    {:ok, profile} = Agents.create(%{name: name})
    assert {:error, changeset} = Agents.create(%{name: " #{name} "})
    assert {"has already been taken", _} = changeset.errors[:name]
    assert {:ok, distinct} = Agents.create(%{name: String.downcase(name)})
    assert distinct.id != profile.id

    {:ok, _archived} = Agents.archive(profile)
    assert {:error, changeset} = Agents.create(%{name: name})
    assert {"has already been taken", _} = changeset.errors[:name]
  end

  test "rejects duplicate rename without changing the saved profile", %{name: name} do
    {:ok, _existing} = Agents.create(%{name: name})
    {:ok, profile} = Agents.create(%{name: name <> " other"})

    assert {:error, changeset} = Agents.update(profile, %{name: " #{name} "})
    assert {"has already been taken", _} = changeset.errors[:name]
    assert Agents.get(profile.id).name == profile.name
  end

  test "trims names on creation and rename without changing instructions", %{name: name} do
    assert {:ok, profile} =
             Agents.create(%{
               name: " #{name} ",
               model: "  ",
               instructions: "  Keep spacing\n"
             })

    assert profile.name == name
    assert profile.model == nil
    assert profile.instructions == "  Keep spacing\n"
    assert {:ok, renamed} = Agents.update(profile, %{name: " #{name} renamed "})
    assert renamed.name == name <> " renamed"
    assert Agents.get(profile.id).name == renamed.name
    assert renamed.instructions == profile.instructions

    for attrs <- [%{}, %{name: " \n "}] do
      assert {:error, changeset} = Agents.create(attrs)
      assert changeset.errors[:name]
    end

    assert {:error, changeset} = Agents.update(renamed, %{name: "  "})
    assert changeset.errors[:name]
    assert Agents.get(profile.id).name == renamed.name
  end

  test "schema omits key and enabled while retaining avatar, archive and audit fields" do
    fields = Profile.__schema__(:fields)
    refute :key in fields
    refute :enabled in fields

    for field <- [:avatar_ref, :archived_at, :inserted_at, :updated_at] do
      assert field in fields
    end
  end

  test "validates model identifiers and byte limits", %{name: name} do
    profile = %Profile{}

    for attrs <- [
          %{model: String.duplicate("x", 241)},
          %{thinking_level: "invented"},
          %{name: String.duplicate("x", 121)},
          %{avatar_ref: "https://example.com/avatar"},
          %{avatar_ref: "ABCD"},
          %{instructions: String.duplicate("é", 32_769)}
        ] do
      refute Agents.change(profile, Map.merge(%{name: name}, attrs)).valid?
    end

    assert Agents.change(profile, %{
             name: name,
             model: "",
             instructions: String.duplicate("é", 32_768)
           }).valid?

    for model <- ["model", "provider/model"] do
      assert Agents.change(profile, %{name: name, model: model}).valid?
    end

    for level <- ~w(off minimal low medium high xhigh max) do
      assert Agents.change(profile, %{name: name, thinking_level: level}).valid?
    end
  end
end
