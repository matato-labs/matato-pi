import { Route, Routes, Link } from 'react-router-dom';

import { AgentsScreen } from './screens/agents.js';

import { ChannelsScreen } from './screens/channels.js';

import { DiagnosticsScreen } from './screens/diagnostics.js';

import { SettingsScreen } from './screens/settings.js';

import { Workspace } from './screens/workspace.js';

/**
 * Route desktop and web navigation to the shared workspace and settings screens.
 * @returns Application routes, including the not-found fallback.
 */
export function App() {
  return (
    <Routes>
      <Route path="/" element={<Workspace />} />
      <Route path="/sessions/:id" element={<Workspace />} />
      <Route path="/agents" element={<AgentsScreen />} />
      <Route path="/agents/new" element={<AgentsScreen />} />
      <Route path="/agents/:id/edit" element={<AgentsScreen />} />
      <Route path="/settings" element={<SettingsScreen />} />
      <Route path="/settings/channels" element={<ChannelsScreen />} />
      <Route path="/dashboard/*" element={<DiagnosticsScreen />} />
      <Route path="/dev/dashboard/*" element={<DiagnosticsScreen />} />
      <Route
        path="*"
        element={
          <main className="mx-auto flex min-h-dvh max-w-3xl flex-col items-start justify-center gap-6 p-8">
            <h1>Page not found</h1>
            <Link
              className="inline-flex min-h-11 items-center rounded-full bg-base-200 px-4 py-2 font-medium hover:bg-base-content/10"
              to="/"
            >
              Return to conversations
            </Link>
          </main>
        }
      />
    </Routes>
  );
}
