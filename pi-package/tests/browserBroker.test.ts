import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

// Exercise the SDK's real MCP connection and default transport, not a substitute HTTP client.
import { InMemoryAuthStorageBackend } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
import {
  createDefaultTransport,
  McpOAuthCredentialStore,
  McpServerConnection,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import { setEnvironment } from "./toolFixture.ts";

const extension = fileURLToPath(new URL("../extensions/browser.ts", import.meta.url));
const token = "disposableBrowserBridgeToken";
const session = "disposableBrowserSession";
type Rpc = {
  id?: number | string;
  method: string;
  params?: { protocolVersion?: string; name?: string };
};
type Call = { path: string; headers: IncomingHttpHeaders; rpc: Rpc };

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  assert(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server) {
  const closed = once(server, "close");

  server.close();
  server.closeAllConnections();
  await closed;
}

function brokerResult(rpc: Rpc, paused: boolean) {
  if (rpc.method === "initialize")
    return {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "owned-browser-broker", version: "1" },
    };
  if (rpc.method === "tools/list")
    return {
      tools: ["browser_snapshot", "browser_click"].map((name) => ({
        name,
        description: "Use the managed page",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      })),
    };
  if (rpc.method === "tools/call")
    return {
      content: [
        { type: "text", text: paused ? "Browser paused for human control" : "fixture-page-marker" },
      ],
      ...(paused ? { isError: true } : {}),
    };
  return {};
}

async function brokerFixture() {
  const root = await mkdtemp(join(tmpdir(), "browser-broker-"));
  const state = {
    calls: new Array<Call>(),
    redirected: 0,
    location: "",
    status: 200,
    paused: false,
  };
  const server = createServer(async (req, res) => {
    if (req.url !== "/api/internal/browser/mcp") {
      state.redirected++;
      res.end();
      return;
    }
    const chunks: Array<Buffer> = [];

    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const rpc = JSON.parse(Buffer.concat(chunks).toString()) as Rpc;

    state.calls.push({ path: req.url, headers: req.headers, rpc });
    if (rpc.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (rpc.method === "tools/call" && state.status !== 200) {
      res.writeHead(state.status, { Location: state.location });
      res.end(`Do not expose ${token} ${session}`);
      return;
    }
    const result = brokerResult(rpc, state.paused);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  const foreign = createServer((_req, res) => {
    state.redirected++;
    res.end();
  });
  const base = await listen(server);
  const foreignUrl = await listen(foreign);
  const restore = setEnvironment({
    WEB_APP_URL: base,
    MATATO_PI_BRIDGE_TOKEN: token,
    MATATO_PI_SESSION_ID: session,
    MATATO_PI_GENERATION: "untrusted-generation",
    PLAYWRIGHT_MCP_CDP_ENDPOINT: foreignUrl,
    PLAYWRIGHT_MCP_EXECUTABLE_PATH: "/does-not-exist",
    MATATO_PI_BROWSER_EXECUTABLE: "/does-not-exist",
  });
  const loaded = await discoverAndLoadExtensions([extension], root, join(root, "agent"));

  assert.deepEqual(loaded.errors, []);
  const registration = loaded.runtime.mcpServers.list()[0];

  assert(registration);
  const connection = new McpServerConnection({
    entry: { ...registration, source: extension, scope: "extension" },
    cwd: root,
    createTransport: createDefaultTransport,
    credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
    onTools() {},
  });

  return {
    connection,
    state,
    base,
    foreignUrl,
    async dispose() {
      await connection.close();
      restore();
      await Promise.all([close(server), close(foreign)]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("registered browser MCP uses the scoped broker for discovery, execution and paused reads", async () => {
  const fixture = await brokerFixture();

  try {
    const client = await fixture.connection.getClient();

    assert.deepEqual(
      fixture.connection.tools.map((tool) => tool.name),
      ["browser_snapshot", "browser_click"],
    );
    assert.deepEqual(await fixture.connection.callTool("browser_snapshot", {}, {}), {
      content: [{ type: "text", text: "fixture-page-marker" }],
    });
    await client.ping();
    fixture.state.paused = true;
    assert.deepEqual(await fixture.connection.callTool("browser_snapshot", {}, {}), {
      content: [{ type: "text", text: "Browser paused for human control" }],
      isError: true,
    });
    assert.deepEqual(
      fixture.state.calls.map(({ rpc }) => rpc.method),
      ["initialize", "notifications/initialized", "tools/list", "tools/call", "ping", "tools/call"],
    );
    for (const call of fixture.state.calls) {
      assert.equal(call.headers.authorization, `Bearer ${token}`);
      assert.equal(call.headers["x-matato-pi-session"], session);
      assert.equal(call.headers["x-matato-pi-generation"], undefined);
      assert.equal(
        call.headers["mcp-protocol-version"],
        call.rpc.method === "initialize" ? undefined : "2024-11-05",
      );
      assert.equal(call.path, "/api/internal/browser/mcp");
    }
    assert.equal(fixture.state.redirected, 0);
  } finally {
    await fixture.dispose();
  }
});

test("browser broker redirects and errors never leak credentials or repeat uncertain tool calls", async () => {
  const fixture = await brokerFixture();

  try {
    await fixture.connection.getClient();
    const locations = [fixture.foreignUrl, `${fixture.base}/redirected`];
    const cases = [302, 307, 308, 401, 403, 500].flatMap((status) =>
      locations.map((location) => ({ status, location })),
    );

    for (const { status, location } of cases) {
      fixture.state.status = status;
      fixture.state.location = location;
      const before = fixture.state.calls.length;

      await assert.rejects(fixture.connection.callTool("browser_click", {}, {}), (error: Error) => {
        assert.match(error.message, /no retry was made/);
        assert(!error.message.includes(token));
        assert(!error.message.includes(session));
        return true;
      });
      assert.equal(fixture.state.calls.length, before + 1);
      assert.equal(fixture.state.redirected, 0);
    }
  } finally {
    await fixture.dispose();
  }
});

test("browser registration fails closed without valid host integration", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-registration-"));
  const valid = {
    WEB_APP_URL: "http://127.0.0.1:43210",
    MATATO_PI_BRIDGE_TOKEN: token,
    MATATO_PI_SESSION_ID: session,
  };
  const invalid = [
    { WEB_APP_URL: undefined },
    { MATATO_PI_BRIDGE_TOKEN: undefined },
    { MATATO_PI_SESSION_ID: undefined },
    ...[
      "https://127.0.0.1:43210",
      "http://example.com",
      "http://127.0.0.1:0",
      "http://127.0.0.1:65536",
      "http://127.1",
      "http://user@127.0.0.1",
      "http://127.0.0.1/path",
      "http://127.0.0.1/?query",
      "http://127.0.0.1/#hash",
      "http://127.0.0.1\n",
    ].map((WEB_APP_URL) => ({ WEB_APP_URL })),
    ...["", "bad\nvalue", "!echo unsafe", "${API_TOKEN}", "space value"].flatMap((value) => [
      { MATATO_PI_BRIDGE_TOKEN: value },
      { MATATO_PI_SESSION_ID: value },
    ]),
  ];

  try {
    const restore = setEnvironment({
      WEB_APP_URL: undefined,
      MATATO_PI_BRIDGE_TOKEN: undefined,
      MATATO_PI_SESSION_ID: undefined,
    });

    try {
      const loaded = await discoverAndLoadExtensions([extension], root, join(root, "agent"));

      assert.deepEqual(loaded.errors, []);
      assert.deepEqual(loaded.runtime.mcpServers.list(), []);
    } finally {
      restore();
    }
    for (const values of invalid) {
      const restore = setEnvironment({ ...valid, ...values });

      try {
        const loaded = await discoverAndLoadExtensions([extension], root, join(root, "agent"));

        assert.equal(loaded.errors.length, 1);
        assert.deepEqual(loaded.runtime.mcpServers.list(), []);
      } finally {
        restore();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
