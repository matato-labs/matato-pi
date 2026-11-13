// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { WebhookEditor } from '../../../src/ui/components/webhookEditor.tsx';
import { webhook } from '../../support/ui/fixtures.ts';
import { staticUi } from '../../support/ui/render.tsx';

it('renders a new webhook form', () => {
  expect(
    staticUi(<WebhookEditor agentId={1} onSaved={() => {}} onCancel={() => {}} />),
  ).toMatchSnapshot();
});

it('renders a populated disabled webhook form', () => {
  expect(
    staticUi(
      <WebhookEditor
        agentId={1}
        webhook={webhook({ enabled: false })}
        onSaved={() => {}}
        onCancel={() => {}}
      />,
    ),
  ).toMatchSnapshot();
});
