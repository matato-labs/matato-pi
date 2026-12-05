import { isBuiltin } from 'node:module';

import { runtimeCycles, type ModuleEdge, type SourceGraph } from './graph.ts';

const backend = /^src\/(domain|storage|pi|channel|browser|server|desktop|cli)\//;
const entrypoints = /^src\/(server|desktop|cli|ui)\//;
const outer = /^src\/(storage|pi|channel|browser|server|desktop|cli|ui)\//;
const filesystem = /^(?:node:)?fs(?:\/|$)|^proper-lockfile(?:\/|$)/;
const database = /^(?:node:sqlite|better-sqlite3|drizzle-orm|drizzle-kit)(?:\/|$)/;
const nativeSecrets = /^@napi-rs\/keyring(?:\/|$)/;
const processNetwork =
  /^(?:node:)?(?:child_process|process|cluster|worker_threads|http2?|https|net|tls|dns|dgram|inspector)(?:\/|$)|^(?:undici|ws)(?:\/|$)/;
const browserImplementation = /^(?:@playwright\/mcp|playwright|playwright-core)(?:\/|$)/;
const framework =
  /^(?:electron|fastify|react|react-dom|react-router-dom)(?:\/|$)|^@(?:electron|fastify)\//;

function hostImplementation(target: string): boolean {
  return (
    isBuiltin(target) ||
    target.startsWith('node:') ||
    /^(?:electron|fastify)(?:\/|$)|^@(?:electron|fastify)\//.test(target) ||
    [filesystem, database, processNetwork, nativeSecrets, browserImplementation].some((pattern) =>
      pattern.test(target),
    )
  );
}

function privateDomain(edge: ModuleEdge): boolean {
  const source = /^src\/domain\/([^/]+)\//.exec(edge.source)?.[1];
  const target = /^src\/domain\/([^/]+)\//.exec(edge.target)?.[1];

  return Boolean(target && source !== target && edge.target !== `src/domain/${target}/index.ts`);
}

const rules: Array<{ name: string; source: RegExp; forbidden: (edge: ModuleEdge) => boolean }> = [
  {
    name: 'shared stays independent of application layers and Node/Electron',
    source: /^src\/shared\//,
    forbidden: ({ target }) =>
      (target.startsWith('src/') && !target.startsWith('src/shared/')) ||
      hostImplementation(target),
  },
  {
    name: 'UI stays independent of backend and Node/Electron',
    source: /^src\/ui\//,
    forbidden: ({ target }) => backend.test(target) || hostImplementation(target),
  },
  {
    name: 'Desktop does not embed the server runtime or its workers',
    source: /^src\/desktop\//,
    forbidden: ({ target }) =>
      /^src\/(server|pi|channel|browser|cli)\//.test(target) ||
      (target.startsWith('src/storage/') && target !== 'src/storage/legacyDesktopPreferences.ts') ||
      /^(?:fastify|@fastify\/|better-sqlite3|@napi-rs\/keyring)/.test(target) ||
      browserImplementation.test(target),
  },
  {
    name: 'server runs without Electron',
    source: /^src\/server\//,
    forbidden: ({ target }) => /^src\/desktop\/|^electron(?:\/|$)/.test(target),
  },
  {
    name: 'domains use ports, not adapter or I/O/framework implementations',
    source: /^src\/domain\//,
    forbidden: ({ target }) =>
      outer.test(target) ||
      [filesystem, database, processNetwork, framework, nativeSecrets, browserImplementation].some(
        (pattern) => pattern.test(target),
      ),
  },
  {
    name: 'adapters stay independent of entrypoints and UI',
    source: /^src\/(storage|pi|channel|browser)\//,
    forbidden: ({ target }) => entrypoints.test(target),
  },
  {
    name: 'server API uses services, not storage/Pi/browser or filesystem/database/native-secret implementations',
    source: /^src\/server\/api\//,
    forbidden: ({ target }) =>
      /^src\/(storage|pi|browser)\//.test(target) ||
      [filesystem, database, nativeSecrets, browserImplementation].some((pattern) =>
        pattern.test(target),
      ),
  },
  {
    name: 'domain consumers use public root index.ts exports',
    source: /^src\//,
    forbidden: privateDomain,
  },
];

export function architectureChecks(graph: SourceGraph) {
  const checks = rules.map(({ name, source, forbidden }) => ({
    name,
    violations: graph.edges
      .filter((edge) => source.test(edge.source) && forbidden(edge))
      .map((edge) => `${name}: ${edge.source} -> ${edge.target}`),
  }));

  return [...checks, { name: 'runtime file cycles', violations: runtimeCycles(graph) }];
}
