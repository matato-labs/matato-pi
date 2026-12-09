// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { AgentDialog, Composer } from '../../../src/ui/components/composer.tsx';
import type { ExtensionDialog } from '../../../src/ui/apiTypes.ts';
import { view } from '../../support/ui/fixtures.ts';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

const controls: Omit<ComponentProps<typeof Composer>, 'view' | 'draft'> = {
  name: 'Travel planner',
  attachments: { files: [], setFiles: () => {} },
  pending: false,
  setDraft: () => {},
  appendTranscript: () => {},
  send: () => {},
  stop: () => {},
  abort: () => {},
  removeQueued: async () => true,
};

it('renders an empty ready composer', () => {
  expect(staticUi(<Composer {...controls} view={view()} draft="" />)).toMatchSnapshot();
});

it.each(['settled', 'working'] as const)(
  'expands and resets the %s composer fallback as the draft changes and sends',
  async (status) => {
    vi.stubGlobal('CSS', { supports: () => false });
    const measuredHeights: Array<string> = [];
    vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLTextAreaElement,
    ) {
      measuredHeights.push(this.style.height);
      return this.value.includes('\n') ? 120 : 44;
    });
    const send = vi.fn();
    const stop = vi.fn();
    function Editor() {
      const [draft, setDraft] = useState('');
      return (
        <Composer
          {...controls}
          view={view({ status })}
          draft={draft}
          setDraft={setDraft}
          stop={stop}
          send={() => {
            send(draft);
            setDraft('');
          }}
        />
      );
    }
    renderUi(<Editor />);
    const user = userEvent.setup();
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(input.rows).toBe(1);
    expect(input.style.height).toBe('44px');
    fireEvent.change(input, { target: { value: 'First line\nSecond line' } });
    expect(input.style.height).toBe('120px');
    fireEvent.change(input, { target: { value: '' } });
    expect(input.style.height).toBe('44px');

    fireEvent.change(input, { target: { value: '   ' } });
    if (status === 'working') {
      expect(screen.queryByRole('button', { name: 'Queue follow-up' })).toBeNull();
    } else {
      const sendButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
      expect(sendButton.disabled).toBe(true);
      await user.click(sendButton);
    }
    expect(send).not.toHaveBeenCalled();
    expect(input.value).toBe('   ');

    fireEvent.change(input, { target: { value: 'First line\nSecond line' } });
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: status === 'working' ? 'Queue follow-up' : 'Send',
    });
    await user.click(submit);
    expect(send).toHaveBeenCalledExactlyOnceWith('First line\nSecond line');
    expect(input.value).toBe('');
    expect(input.style.height).toBe('44px');
    expect(measuredHeights.every((height) => height === 'auto')).toBe(true);
    if (status === 'working') {
      await user.click(screen.getByRole('button', { name: 'Stop' }));
      expect(stop).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'Queue follow-up' })).toBeNull();
    } else expect(submit.disabled).toBe(true);
  },
);

it('renders a working composer with draft and queued turns', () => {
  const current = view({
    status: 'working',
    queue: { steering: ['Focus on museums.'], followUp: ['Include a rainy-day plan.'] },
    queued_turns: [{ id: 'rainy-day', message: 'Include a rainy-day plan.' }],
  });
  expect(
    staticUi(<Composer {...controls} view={current} draft="Use public transport." />),
  ).toMatchSnapshot();
});

it('renders matching slash commands while a request is pending', () => {
  const current = view({
    commands: [
      {
        name: 'skill:travel',
        description: 'Plan a trip',
        source: 'skill',
        sourceInfo: { scope: 'project' },
      },
    ],
  });
  expect(
    staticUi(<Composer {...controls} pending view={current} draft="/travel" />),
  ).toMatchSnapshot();
});

it('renders an empty command match list', () => {
  expect(staticUi(<Composer {...controls} view={view()} draft="/missing" />)).toMatchSnapshot();
});

it.each<ExtensionDialog['method']>(['select', 'confirm', 'input', 'editor'])(
  'renders a %s agent dialog',
  (method) => {
    const dialog: ExtensionDialog = {
      id: 'travel-question',
      method,
      title: 'Choose a budget',
      message: 'What is your travel budget?',
      options: ['Economy', 'Standard'],
      prefill: '200 EUR',
      placeholder: 'Enter a budget',
    };
    expect(
      staticUi(<AgentDialog dialog={dialog} pending={method === 'confirm'} respond={() => {}} />),
    ).toMatchSnapshot();
  },
);
