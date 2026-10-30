import Config

test_storage =
  Path.join(System.tmp_dir!(), "pi-bot-test-#{System.system_time(:microsecond)}")

database_path = Path.join(test_storage, "pi-bot.sqlite3")
File.mkdir_p!(test_storage)

config :web_app,
  database_path: database_path,
  session_dir: Path.join(test_storage, "sessions"),
  automation_storage_path: test_storage,
  channel_media_root: Path.join(test_storage, "channelMedia"),
  secrets_key: :crypto.strong_rand_bytes(32)

config :web_app, WebApp.Data.Repo,
  database: database_path,
  pool_size: 1,
  busy_timeout: 5_000

# We don't run a server during test. If one is required,
# you can enable the server option below.
config :web_app, WebAppWeb.Endpoint,
  http: [ip: {127, 0, 0, 1}, port: 4002],
  secret_key_base: "Yh6wJocyGs4emyNF2ylabDMK6w1hLXsjv2jtFzqJZBTw0Gu/TW4e7tXx7JNJfpYE",
  server: false

# In test we don't send emails
config :web_app, WebApp.Mailer, adapter: Swoosh.Adapters.Test

# Disable swoosh api client as it is only required for production adapters
config :swoosh, :api_client, false

# Print only warnings and errors during test
config :logger, level: :warning

# Initialize plugs at runtime for faster test compilation
config :phoenix, :plug_init_mode, :runtime

# Enable helpful, but potentially expensive runtime checks
config :phoenix_live_view,
  enable_expensive_runtime_checks: true

# Sort query params output of verified routes for robust url comparisons
config :phoenix,
  sort_verified_routes_query_params: true
