import { Route, Routes, useLocation } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { ActionLink } from './components/actions.tsx';

import { AgentsScreen } from './screens/agents.tsx';

import { ChannelsScreen } from './screens/channels.tsx';

import { DiagnosticsScreen } from './screens/diagnostics.tsx';

import { SettingsScreen } from './screens/settings.tsx';

import { Workspace } from './screens/workspace.tsx';

/**
 * Route desktop and web navigation to the shared workspace and settings screens.
 * @returns Application routes, including the not-found fallback.
 */
export function App() {
  const navigation = useLocation().state as { resetWorkspace?: boolean } | null;

  return (
    <Routes>
      <Route
        path="/"
        element={<Workspace key={navigation?.resetWorkspace ? 'home' : undefined} />}
      />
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
            <ActionLink
              label="Return to conversations"
              icon={ArrowLeft}
              to="/"
              appearance="primary"
            />
          </main>
        }
      />
    </Routes>
  );
}
