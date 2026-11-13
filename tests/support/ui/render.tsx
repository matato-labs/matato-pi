import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { diagnosticsApi } from '../../../src/ui/diagnosticsApi.ts';
import {
  agent,
  automation,
  configuration,
  connection,
  diagnostics,
  groups,
  models,
  secrets,
  session,
  timestamp,
  webhook,
} from './fixtures.ts';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubEnv('TZ', 'UTC');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(timestamp);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('Unseeded UI API request')));
  vi.spyOn(api, 'agents').mockResolvedValue({ agents: [agent()] });
  vi.spyOn(api, 'botGroups').mockResolvedValue({ groups });
  vi.spyOn(api, 'automations').mockResolvedValue({ automations: [automation()] });
  vi.spyOn(api, 'models').mockResolvedValue({ models });
  vi.spyOn(api, 'settings').mockResolvedValue({ configuration, secrets_configured: true });
  vi.spyOn(api, 'secrets').mockResolvedValue({ secrets, configured: true });
  vi.spyOn(api, 'webhooks').mockResolvedValue({ webhooks: [webhook()] });
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [connection()] });
  vi.spyOn(api, 'createSession').mockResolvedValue({ session: session() });
  vi.spyOn(diagnosticsApi, 'diagnostics').mockResolvedValue(diagnostics);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'desktop');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function routeContext(node: ReactNode, route: string, path: string) {
  return (
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route path={path} element={node} />
      </Routes>
    </MemoryRouter>
  );
}

export function renderUi(node: ReactNode, route = '/', path = '*') {
  return render(routeContext(node, route, path));
}

// Preserve ID relationships while removing React's process-wide root counter.
export function markup(node: Element | string): string {
  const html = typeof node === 'string' ? node : node.outerHTML;
  const ids = new Map<string, string>();
  return html.replace(/_[rR]_[\w-]+?_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `_react-${ids.size + 1}_`);
    return ids.get(id)!;
  });
}

export function staticUi(node: ReactNode): string {
  return markup(renderToStaticMarkup(routeContext(node, '/', '*')));
}
