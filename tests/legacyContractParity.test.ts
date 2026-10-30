import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { expect, test } from 'vitest';
import type { JsonObject, Session } from '../src/domain/sessions/index.js';
import { apiFixture } from './apiFixture.js';
import { temporaryDirectory } from './storageFixtures.js';

type Request = { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: JsonObject };
type AutomationData = {
  id: number;
  session_id: string;
  agent_id: number;
  job_name: string;
  enabled: boolean;
  schedule: string;
  user_prompt: string;
  can_overlap: boolean;
};
type Body = {
  automation?: AutomationData;
  automations?: Array<AutomationData>;
  session?: Session;
  error?: string;
  errors?: Record<string, Array<string>>;
  destinations?: Array<JsonObject>;
};
type Observation = { status: number; body: Body | null; counts: Record<string, number> };
const countedTables = ['automations', 'remote_sessions', 'session_turns', 'channel_deliveries'];

function matrix(file: string): Array<Request> {
  const job = {
    agent_id: 1,
    job_name: 'contractFixture',
    enabled: false,
    schedule: '0 9 * * *',
    user_prompt: 'Never execute',
    can_overlap: false,
  };
  return [
    { method: 'GET', url: '/api/automations' },
    { method: 'POST', url: '/api/automations', payload: job },
    { method: 'GET', url: '/api/automations/1' },
    { method: 'POST', url: '/api/automations', payload: job },
    { method: 'PATCH', url: '/api/automations/1', payload: { agent_id: 2 } },
    { method: 'PUT', url: '/api/automations/1', payload: { schedule: 'invalid' } },
    {
      method: 'PATCH',
      url: '/api/automations/1',
      payload: { job_name: 'Renamed fixture', user_prompt: 'messageSend destination unchanged' },
    },
    { method: 'GET', url: '/api/automations' },
    { method: 'GET', url: '/api/automations/malformed' },
    { method: 'DELETE', url: '/api/automations/1' },
    { method: 'GET', url: '/api/automations/1' },
    { method: 'DELETE', url: '/api/automations/1' },
    {
      method: 'POST',
      url: '/api/sessions',
      payload: { session_file: file, pi_session_id: 'contractPi', name: 'Registered fixture' },
    },
    {
      method: 'POST',
      url: '/api/sessions',
      payload: { session_file: file, pi_session_id: 'contractPi', name: 'Renamed registration' },
    },
    { method: 'POST', url: '/api/sessions', payload: { session_file: null } },
    { method: 'POST', url: '/api/sessions', payload: { name: 'Incomplete registration' } },
    { method: 'POST', url: '/api/sessions', payload: { session_file: `${file}.missing` } },
    { method: 'GET', url: '/api/internal/message-destinations' },
    { method: 'GET', url: '/api/internal/message-destinations?extra=1' },
    { method: 'GET', url: '/api/internal/message-status?id=malformed' },
    { method: 'GET', url: '/api/internal/message-status?id=1&extra=1' },
    { method: 'GET', url: '/api/internal/message-status?id=1' },
    {
      method: 'POST',
      url: '/api/internal/message-send',
      payload: { destination: { connection_id: '1', channel_key: '42' }, text: 'No delivery', request_key: 'invalid' },
    },
    { method: 'GET', url: '/api/internal/channel-status' },
    { method: 'POST', url: '/api/internal/channel-actions', payload: { action: 'send', text: 'No delivery' } },
    { method: 'GET', url: '/api/internal/agents' },
    { method: 'GET', url: '/api/internal/bot-messages' },
    { method: 'POST', url: '/api/internal/bot-messages', payload: { bot_ids: ['2'], message: 'No delivery' } },
    { method: 'GET', url: '/api/internal/threads' },
  ];
}

// Compile the archived baseline in legacy/elixir before running this opt-in comparison:
// PR10_LEGACY_PARITY=1 npm exec vitest -- run tests/legacyContractParity.test.ts
// No app startup: only a temporary Repo, PubSub and bridge registry; no scheduler, Pi or provider worker.
const legacyScript = String.raw`
root = System.fetch_env!("PR10_FIXTURE_ROOT")
Logger.configure(level: :warning)
Application.put_env(:tzdata, :autoupdate, :disabled)
Application.put_env(:web_app, :session_dir, System.fetch_env!("PR10_SESSION_ROOT"))
Application.put_env(:web_app, :automation_storage_path, root)
Application.put_env(:web_app, WebApp.Data.Repo, database: Path.join(root, "legacy.sqlite3"), pool_size: 1)
{:ok, _} = Application.ensure_all_started(:ecto_sqlite3)
{:ok, _} = Application.ensure_all_started(:phoenix)
{:ok, supervisor} = Supervisor.start_link([
  {Phoenix.PubSub, name: WebApp.PubSub},
  {Registry, keys: :unique, name: WebApp.Bridge.Registry}
], strategy: :one_for_one)
{:ok, _, _} = Ecto.Migrator.with_repo(WebApp.Data.Repo, fn repo ->
  Ecto.Migrator.run(repo, Path.expand("priv/repo/migrations"), :up, all: true, log: false)
  {:ok, _} = WebApp.Agents.create(%{name: "Contract fixture"})
  token = WebApp.Bridge.issue(nil)
  observations = root |> Path.join("requests.json") |> File.read!() |> Jason.decode!() |> Enum.map(fn request ->
    payload = if Map.has_key?(request, "payload"), do: Jason.encode!(request["payload"]), else: ""
    conn = Plug.Test.conn(request["method"], request["url"], payload)
      |> Plug.Conn.put_req_header("content-type", "application/json")
      |> Plug.Conn.put_req_header("accept", "application/json")
      |> Plug.Conn.put_req_header("authorization", "Bearer " <> token)
      |> Plug.Conn.put_private(:phoenix_endpoint, WebAppWeb.Endpoint)
      |> Plug.Parsers.call(Plug.Parsers.init(parsers: [:json], json_decoder: Jason))
      |> WebAppWeb.Router.call(WebAppWeb.Router.init([]))
    counts = Map.new(~w(automations remote_sessions session_turns channel_deliveries), fn table ->
      %{rows: [[count]]} = Ecto.Adapters.SQL.query!(repo, "SELECT count(*) FROM " <> table)
      {table, count}
    end)
    %{status: conn.status, body: if(conn.resp_body == "", do: nil, else: Jason.decode!(conn.resp_body)), counts: counts}
  end)
  File.write!(Path.join(root, "observations.json"), Jason.encode!(observations))
end)
WebApp.Bridge.revoke()
Supervisor.stop(supervisor)
`;

function legacyObservations(root: string, sessionRoot: string, requests: Array<Request>): Array<Observation> {
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'tmp'));
  writeFileSync(join(root, 'requests.json'), JSON.stringify(requests));
  const result = spawnSync('mix', ['run', '--no-start', '--no-compile', '--no-deps-check', '-e', legacyScript], {
    cwd: join(process.cwd(), 'legacy', 'elixir'),
    timeout: 30_000,
    stdio: 'pipe',
    env: {
      PATH: process.env.PATH,
      HOME: join(root, 'home'),
      TMPDIR: join(root, 'tmp'),
      MIX_ENV: 'test',
      LANG: 'C.UTF-8',
      WEB_APP_TIME_ZONE: 'Europe/Berlin',
      OTEL_ENDPOINT: '',
      MIX_ARCHIVES: process.env.MIX_ARCHIVES ?? join(homedir(), '.mix', 'archives'),
      PR10_FIXTURE_ROOT: root,
      PR10_SESSION_ROOT: sessionRoot,
    },
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  return JSON.parse(readFileSync(join(root, 'observations.json'), 'utf8'));
}
function normalizeAutomation(job: AutomationData): AutomationData {
  expect(job.session_id).toMatch(/^[A-Za-z0-9_-]{12}$/);
  return { ...job, session_id: 'generatedJob' };
}
function normalizeSession(value: Session): Session {
  expect(value.id).toMatch(/^[A-Za-z0-9_-]{12}$/);
  const timestamps = ['created_at', 'updated_at', 'last_activity_at', 'pinned_at', 'archived_at'] as const;
  const normalized = { ...value, id: 'generatedSession' };
  for (const key of timestamps) {
    const timestamp = value[key];
    if (timestamp === null) continue;
    expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(Number.isNaN(Date.parse(timestamp))).toBe(false);
    normalized[key] = 'timestamp';
  }
  return normalized;
}
function normalize(observation: Observation): Observation {
  if (!observation.body) return observation;
  const body = { ...observation.body };
  if (body.automation) body.automation = normalizeAutomation(body.automation);
  if (body.automations) body.automations = body.automations.map(normalizeAutomation);
  if (body.session) body.session = normalizeSession(body.session);
  return { ...observation, body };
}

test.skipIf(process.env.PR10_LEGACY_PARITY !== '1')(
  'same-fixture legacy Router and Fastify status/body/mutation matrix (29 requests)',
  async () => {
    const fixture = await apiFixture();
    fixture.services.agents.create({ name: 'Contract fixture' });
    const file = join(fixture.root, 'history', 'contract.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: 'contractPi', cwd: fixture.root }) + '\n');
    const requests = matrix(file);
    const baseline = legacyObservations(temporaryDirectory(), join(fixture.root, 'history'), requests);
    expect(baseline).toHaveLength(requests.length);
    const token = fixture.services.bridge.issue('', null, 'contractFixture');
    const observations: Array<Observation> = [];
    for (const request of requests) {
      const response = await fixture.app.inject({ ...request, headers: { authorization: `Bearer ${token}` } });
      const counts = Object.fromEntries(
        countedTables.map((table) => [
          table,
          fixture.database.sqlite.prepare<[], { count: number }>(`SELECT count(*) AS count FROM ${table}`).get()!.count,
        ]),
      );
      observations.push({
        status: response.statusCode,
        body: response.body === '' ? null : response.json<Body>(),
        counts,
      });
    }
    for (const [index, request] of requests.entries()) {
      expect
        .soft(normalize(observations[index]!), `${request.method} ${request.url}`)
        .toEqual(normalize(baseline[index]!));
    }
    expect(observations[1]!.body!.automation!.session_id).toBe(observations[6]!.body!.automation!.session_id);
    expect(observations[12]!.body!.session!.id).toBe(observations[13]!.body!.session!.id);
    expect(observations[9]!.counts).toEqual({
      automations: 0,
      remote_sessions: 1,
      session_turns: 0,
      channel_deliveries: 0,
    });
    expect(observations.at(-1)!.counts).toEqual({
      automations: 0,
      remote_sessions: 2,
      session_turns: 0,
      channel_deliveries: 0,
    });
  },
  45_000,
);
