import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { browserConfig } from "../extensions/browser.ts";

test("registers the pinned local server without launching a browser or using a shared profile", () => {
  const config = browserConfig({}, "/tmp/matato-pi-browser-test");
  assert.equal(config.command, "node");
  assert(existsSync(config.args[0]!));
  assert(config.args.includes("--user-data-dir"));
  assert.equal(
    config.args[config.args.indexOf("--user-data-dir") + 1],
    "/tmp/matato-pi-browser-test/profile",
  );
  assert(config.args.includes("--sandbox"));
  assert(config.args.includes("--no-webmcp"));
  for (const forbidden of ["--headless", "--cdp-endpoint", "--extension"])
    assert(!config.args.includes(forbidden));
  assert.equal(config.exposure, "deferred");
  assert.equal(config.timeout, 90);
  assert.equal(config.env.PLAYWRIGHT_MCP_HEADLESS, "false");
});

test("accepts only an operator-configured absolute executable, not browser flags", () => {
  for (const executable of ["", " ", "brave", "--cdp-endpoint=http://localhost:9222"])
    assert.throws(() => browserConfig({ MATATO_PI_BROWSER_EXECUTABLE: executable }, "/tmp/test"));

  const config = browserConfig({ MATATO_PI_BROWSER_EXECUTABLE: "/usr/bin/brave" }, "/tmp/test");
  assert.deepEqual(config.args.slice(-2), ["--executable-path", "/usr/bin/brave"]);
});

test("clears inherited MCP endpoints, profiles and configuration without copying app credentials into configuration", () => {
  const config = browserConfig(
    {
      PLAYWRIGHT_MCP_CDP_ENDPOINT: "http://localhost:9222",
      PLAYWRIGHT_MCP_USER_DATA_DIR: "/home/operator/personal",
      PLAYWRIGHT_MCP_CONFIG: "/tmp/other-config.json",
      PLAYWRIGHT_MCP_HEADLESS: "true",
      MATATO_PI_BRIDGE_TOKEN: "secret",
    },
    "/tmp/test",
  );
  assert.deepEqual(config.env, {
    PLAYWRIGHT_MCP_CDP_ENDPOINT: "",
    PLAYWRIGHT_MCP_USER_DATA_DIR: "",
    PLAYWRIGHT_MCP_CONFIG: "",
    PLAYWRIGHT_MCP_HEADLESS: "false",
  });
});
