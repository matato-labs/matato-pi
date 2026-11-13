// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { ThemeProvider } from '../../../src/ui/components/theme.tsx';
import { SettingsLayout, SettingsScreen } from '../../../src/ui/screens/settings.tsx';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders settings navigation with the active section', () => {
  expect(
    staticUi(
      <SettingsLayout section="diagnostics">
        <p>Runtime diagnostics</p>
      </SettingsLayout>,
    ),
  ).toMatchSnapshot();
});

it('renders seeded general defaults after models and settings load', async () => {
  const { container } = renderUi(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
    '/settings',
  );
  await screen.findByRole('option', { name: 'Claude Sonnet (anthropic)' });
  expect(markup(container.querySelector('main')!)).toMatchSnapshot();
});

it('renders seeded secret metadata without stored values', async () => {
  const { container } = renderUi(<SettingsScreen />, '/settings?section=secrets');
  await screen.findByText('SEARCH_API_KEY');
  expect(markup(container)).toMatchSnapshot();
});

it('renders empty secrets with unavailable credential storage', async () => {
  vi.mocked(api.secrets).mockResolvedValue({ secrets: [], configured: false });
  const { container } = renderUi(<SettingsScreen />, '/settings?section=secrets');
  await screen.findByText('No secrets saved yet.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders settings load failure with retry', async () => {
  vi.mocked(api.settings).mockRejectedValue(new Error('Could not load workspace defaults.'));
  const { container } = renderUi(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
  );
  await screen.findByRole('alert');
  expect(markup(container.querySelector('main')!)).toMatchSnapshot();
});
