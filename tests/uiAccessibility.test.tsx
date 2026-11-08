// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { Field } from '../src/ui/components/common.tsx';
import { AgentDialog } from '../src/ui/components/composer.tsx';
import { usePanelFocus } from '../src/ui/hooks/usePanelFocus.ts';

afterEach(cleanup);

it('associates a concise label, existing description, hint and errors with the control', () => {
  const { rerender } = render(
    <>
      <span id="extra">Extra</span>
      <Field label="Name" hint="Use a short name" errors={['Required']}>
        <input id="name" aria-describedby="extra" required />
      </Field>
    </>,
  );
  const input = screen.getByRole('textbox', { name: 'Name' });
  expect(input.id).toBe('name');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const descriptions = input
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent);
  expect(descriptions).toEqual(['Extra', 'Use a short name', 'Required']);
  expect(document.getElementById(input.getAttribute('aria-errormessage')!)?.textContent).toBe(
    'Required',
  );
  rerender(
    <Field label="Name">
      <input />
    </Field>,
  );
  const generated = screen.getByRole('textbox', { name: 'Name' });
  expect(generated.id).toBeTruthy();
  expect(generated.getAttribute('aria-errormessage')).toBeNull();
});

it('labels selects and textareas without replacing caller attributes', () => {
  render(
    <>
      <Field label="Model" hint="Choose a model">
        <select id="model" defaultValue="a">
          <option value="a">A</option>
        </select>
      </Field>
      <Field label="Instructions">
        <textarea rows={3} />
      </Field>
    </>,
  );
  const select = screen.getByRole('combobox', { name: 'Model' });
  expect(select.id).toBe('model');
  expect(document.getElementById(select.getAttribute('aria-describedby')!)?.textContent).toBe(
    'Choose a model',
  );
  expect(screen.getByRole('textbox', { name: 'Instructions' }).getAttribute('rows')).toBe('3');
});

function Panel() {
  usePanelFocus('panel');
  return (
    <div id="panel">
      <button>First</button>
      <div hidden>
        <button>Collapsed</button>
      </div>
      <div inert>
        <button>Inert</button>
      </div>
      <div style={{ display: 'none' }}>
        <button>Hidden</button>
      </div>
      <button>Last</button>
    </div>
  );
}

it('traps focus at visible panel boundaries, excluding collapsed and inert controls', () => {
  render(<Panel />);
  const first = screen.getByRole('button', { name: 'First' });
  const last = screen.getByRole('button', { name: 'Last' });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(document.activeElement).toBe(first);
});

function NestedPanel() {
  usePanelFocus('nested-panel');
  return (
    <div id="nested-panel">
      <button>First visible</button>
      <details>
        <summary>Last visible</summary>
        <details>
          <summary>Hidden summary</summary>
          <button>Hidden nested action</button>
        </details>
      </details>
    </div>
  );
}

it('excludes nested summaries inside a closed disclosure from drawer wraparound', () => {
  render(<NestedPanel />);
  const first = screen.getByRole('button', { name: 'First visible' });
  const last = screen.getByText('Last visible');
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(document.activeElement).toBe(first);
});

it('announces requests without moving focus and restores focus after dismissal', () => {
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  const { unmount } = render(
    <AgentDialog
      dialog={{ id: 'one', method: 'input', title: 'Question' }}
      pending={false}
      respond={vi.fn()}
    />,
  );
  expect(screen.getByRole('status').textContent).toBe('Answer this request using these controls.');
  expect(document.activeElement).toBe(outside);
  screen.getByRole('textbox', { name: 'Your response' }).focus();
  unmount();
  expect(document.activeElement).toBe(outside);
  outside.remove();
});

it('does not move focus on dismissal when the user left the request', () => {
  const outside = document.createElement('button');
  const other = document.createElement('button');
  document.body.append(outside, other);
  outside.focus();
  const { unmount } = render(
    <AgentDialog
      dialog={{ id: 'two', method: 'confirm', title: 'Question' }}
      pending={false}
      respond={vi.fn()}
    />,
  );
  other.focus();
  unmount();
  expect(document.activeElement).toBe(other);
  outside.remove();
  other.remove();
});
