// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import {
  CopyButton,
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
} from '../../../src/ui/components/common.tsx';
import { models } from '../../support/ui/fixtures.ts';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders error and success feedback and a named loading status', () => {
  expect(
    staticUi(
      <>
        <Feedback error="Could not save changes." notice="Draft recovered." />
        <Loading label="Loading bots…" />
      </>,
    ),
  ).toMatchSnapshot();
});

it('renders a page and a field with linked hint and validation errors', () => {
  expect(
    staticUi(
      <Page title="Bot settings" id="bot-settings">
        <Field label="Name" hint="Choose a unique name." errors={['Name is required.']}>
          <input id="bot-name" defaultValue="" required />
        </Field>
      </Page>,
    ),
  ).toMatchSnapshot();
});

it('renders available and unavailable model choices', () => {
  expect(
    staticUi(
      <select defaultValue="retired/model">
        <ModelOptions models={models} current="retired/model" />
      </select>,
    ),
  ).toMatchSnapshot();
});

it.each([
  ['available', undefined],
  ['missing', 'Copy webhook secret'],
  ['denied', 'Copy endpoint for Travel alerts'],
] as const)(
  'copies to the browser clipboard when the Clipboard API is %s',
  async (availability, label) => {
    let clipboard = '';
    const writeText = vi.fn(async (text: string) => {
      if (availability === 'denied') throw new Error('Permission denied');
      clipboard = text;
    });
    vi.stubGlobal('navigator', {
      clipboard: availability === 'missing' ? undefined : { writeText },
    });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    const execCommand = vi.fn(() => {
      const field = document.querySelector('textarea')!;
      clipboard = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });

    try {
      renderUi(<CopyButton text="A useful reply" label={label} />);
      const button = screen.getByRole('button', { name: label ?? 'Copy message' });
      expect(button.textContent).toBe('');
      fireEvent.click(button);
      expect(await screen.findByText('Copied')).toBeTruthy();
      expect(button.textContent).toBe('');
      expect(screen.getByRole('button', { name: label ?? 'Copy message' })).toBe(button);
      expect(clipboard).toBe('A useful reply');
      if (availability !== 'available') {
        expect(document.activeElement).toBe(input);
        expect(document.querySelector('textarea')).toBeNull();
      }
    } finally {
      input.remove();
      Reflect.deleteProperty(document, 'execCommand');
    }
  },
);

it('reports failed local copying without leaving a temporary field', async () => {
  vi.stubGlobal('navigator', { clipboard: undefined });
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: () => false,
  });

  try {
    renderUi(<CopyButton text="A useful reply" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    expect(await screen.findByText(/Could not copy/)).toBeTruthy();
    expect(document.querySelector('textarea')).toBeNull();
  } finally {
    Reflect.deleteProperty(document, 'execCommand');
  }
});

it('renders empty default model choices and the copy control', () => {
  expect(
    staticUi(
      <>
        <select>
          <ModelOptions models={[]} current="" defaultLabel="Project default" />
        </select>
        <CopyButton text="A useful reply" />
      </>,
    ),
  ).toMatchSnapshot();
});
