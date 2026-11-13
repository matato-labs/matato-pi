// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { AutomationEditor } from '../../../src/ui/components/automationEditor.tsx';
import { automation } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders a new automation after timezone settings load', async () => {
  const { container } = renderUi(
    <AutomationEditor agentId={1} onSaved={() => {}} onCancel={() => {}} />,
  );
  await screen.findByText(/Every day at 09:00 · Europe\/Berlin/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders a populated automation after timezone settings load', async () => {
  const { container } = renderUi(
    <AutomationEditor
      agentId={1}
      automation={automation()}
      onSaved={() => {}}
      onCancel={() => {}}
    />,
  );
  await screen.findByText(/Weekdays at 09:00 · Europe\/Berlin/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders timezone failure with saving disabled', async () => {
  vi.mocked(api.settings).mockRejectedValue(new Error('Settings unavailable.'));
  const { container } = renderUi(
    <AutomationEditor agentId={1} onSaved={() => {}} onCancel={() => {}} />,
  );
  await screen.findByText(/Settings unavailable/);
  expect(markup(container)).toMatchSnapshot();
});
