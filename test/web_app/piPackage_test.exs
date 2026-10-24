defmodule WebApp.PiPackageTest do
  use ExUnit.Case, async: false

  alias WebApp.PiPackage

  test "runtime uses the HTTP listener port, not the public URL, and permits an override" do
    old_port = System.get_env("PORT")
    old_url = System.get_env("PI_BOT_API_URL")

    on_exit(fn ->
      if old_port, do: System.put_env("PORT", old_port), else: System.delete_env("PORT")

      if old_url,
        do: System.put_env("PI_BOT_API_URL", old_url),
        else: System.delete_env("PI_BOT_API_URL")
    end)

    System.put_env("PORT", "45678")
    System.delete_env("PI_BOT_API_URL")
    config = Config.Reader.read!("config/runtime.exs", env: :test) |> Keyword.fetch!(:web_app)
    assert config[:automation_api_url] == "http://127.0.0.1:45678"
    assert config[WebAppWeb.Endpoint][:http][:port] == 45678

    System.put_env("PI_BOT_API_URL", "http://private.example:4444")
    config = Config.Reader.read!("config/runtime.exs", env: :test) |> Keyword.fetch!(:web_app)
    assert config[:automation_api_url] == "http://private.example:4444"
  end

  test "package resources default to the root folder and support a deployed package path" do
    old_root = System.get_env("PI_BOT_PACKAGE_ROOT")
    old_config = Application.fetch_env!(:web_app, :pi_package_root)

    on_exit(fn ->
      if old_root,
        do: System.put_env("PI_BOT_PACKAGE_ROOT", old_root),
        else: System.delete_env("PI_BOT_PACKAGE_ROOT")

      Application.put_env(:web_app, :pi_package_root, old_config)
    end)

    System.delete_env("PI_BOT_PACKAGE_ROOT")
    config = Config.Reader.read!("config/runtime.exs", env: :test) |> Keyword.fetch!(:web_app)
    assert config[:pi_package_root] == Path.expand("pi-package")

    System.put_env("PI_BOT_PACKAGE_ROOT", "/srv/pi-package")
    config = Config.Reader.read!("config/runtime.exs", env: :test) |> Keyword.fetch!(:web_app)
    assert config[:pi_package_root] == "/srv/pi-package"
    Application.put_env(:web_app, :pi_package_root, config[:pi_package_root])

    assert PiPackage.args() == [
             "--extension",
             "/srv/pi-package/extensions/automations.ts",
             "--skill",
             "/srv/pi-package/skills"
           ]
  end

  test "child context carries a profile ID only when associated and resources exist" do
    assert Map.new(PiPackage.env())[~c"PI_BOT_AGENT_ID"] == false
    assert Map.new(PiPackage.env(%{id: 42}))[~c"PI_BOT_AGENT_ID"] == ~c"42"

    assert Enum.all?(PiPackage.args() |> Enum.chunk_every(2), fn [_flag, path] ->
             File.exists?(path)
           end)
  end
end
