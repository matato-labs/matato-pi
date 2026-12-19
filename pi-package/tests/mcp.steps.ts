import { Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";

import register from "../extensions/mcp.ts";

const worker = {
  MATATO_PI_SESSION_ID: "session_test",
  MATATO_PI_BRIDGE_TOKEN: "test-token",
  PORT: "4321",
};

type Config = Parameters<Parameters<typeof register>[0]["registerMcpServer"]>[1];

interface World {
  servers: Array<Config>;
}

function load(world: World, environment: NodeJS.ProcessEnv) {
  const original = process.env;
  try {
    process.env = { ...original, ...environment };
    register({
      registerMcpServer(name, config) {
        assert.equal(name, "matato");
        world.servers.push(config);
      },
    });
  } finally {
    process.env = original;
  }
}

When<World>("Pi loads the shared package twice in a worker", function () {
  this.servers = [];
  load(this, worker);
  load(this, worker);
});

Then<World>("each registration uses the worker credentials and a distinct client ID", function () {
  const clients = new Set<string>();
  for (const config of this.servers) {
    assert.ok("url" in config);
    assert.equal(config.url, "http://127.0.0.1:4321/api/internal/mcp");
    assert.equal(config.exposure, "direct");
    assert.equal(config.headers?.Authorization, "Bearer test-token");
    assert.equal(config.headers?.["X-Matato-Pi-Session"], "session_test");
    const client = config.headers?.["X-Matato-Pi-Client"];
    assert.ok(client);
    clients.add(client);
  }
  assert.equal(clients.size, 2);
});

When<World>("the worker has an invalid {word}", function (variable: string) {
  this.servers = [];
  assert.throws(() => load(this, { ...worker, [variable]: "bad\nvalue" }), /valid worker/);
});

Then<World>("Pi does not register Matato", function () {
  assert.deepEqual(this.servers, []);
});
