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
      <Route path="/groups" element={<Workspace />} />
      <Route path="/groups/new" element={<Workspace />} />
      <Route path="/groups/:id" element={<Workspace />} />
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
          <main className="page">
            <h1>Page not found</h1>
            <Link className="button outline" to="/">
              Return to conversations
            </Link>
          </main>
        }
      />
    </Routes>
  );
}
