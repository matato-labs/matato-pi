import { Route, Routes, useLocation, type Location } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { ActionLink } from './components/actions.tsx';
import { BotSwitcher } from './components/botSwitcher.tsx';

import { AgentsScreen } from './screens/agents.tsx';
import { CreateBotModal } from './components/createBotModal.tsx';

import { ChannelsScreen } from './screens/channels.tsx';

import { DiagnosticsScreen } from './screens/diagnostics.tsx';

import { SettingsScreen } from './screens/settings.tsx';
import { VoiceSettingsScreen } from './screens/voiceSettings.tsx';

import { Workspace } from './screens/workspace.tsx';
import { useCompletionNotifications } from './hooks/useCompletionNotifications.ts';

/**
 * Route desktop and web navigation to the shared workspace and settings screens.
 * @returns Application routes, including the not-found fallback.
 */
export function App() {
  useCompletionNotifications();
  const location = useLocation();
  const navigation = location.state as {
    resetWorkspace?: boolean;
    backgroundLocation?: Location;
  } | null;
  const creating = location.pathname === '/agents/new';

  return (
    <>
      <div className="contents" inert={creating}>
        <Routes location={creating ? (navigation?.backgroundLocation ?? '/') : location}>
          <Route
            path="/"
            element={
              <Workspace
                key={navigation?.resetWorkspace ? 'home' : undefined}
                pauseNavigation={creating}
              />
            }
          />
          <Route path="/sessions/:id" element={<Workspace pauseNavigation={creating} />} />
          <Route path="/agents" element={<AgentsScreen />} />
          <Route path="/agents/:id/edit" element={<AgentsScreen />} />
          <Route path="/settings" element={<SettingsScreen />} />
          <Route path="/settings/channels" element={<ChannelsScreen />} />
          <Route path="/settings/voice" element={<VoiceSettingsScreen />} />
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
      </div>
      <BotSwitcher key={location.key} disabled={creating} />
      {creating && <CreateBotModal />}
    </>
  );
}
