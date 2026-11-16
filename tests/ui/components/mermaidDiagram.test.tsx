// @vitest-environment jsdom
import { act, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { Transcript } from '../../../src/ui/components/transcript.tsx';
import { view } from '../../support/ui/fixtures.ts';
import { renderUi } from '../../support/ui/render.tsx';

const { initialize, render } = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn<(id: string, source: string) => Promise<{ svg: string }>>(),
}));

vi.mock('mermaid', () => ({
  default: { initialize, render, mermaidAPI: { defaultConfig: { secure: ['securityLevel'] } } },
}));

function conversation(source: string) {
  return <Transcript view={view({ messages: [{ role: 'assistant', content: source }] })} />;
}

beforeEach(() => {
  render.mockReset();
  render.mockResolvedValue({ svg: '<svg><text>Start to finish</text></svg>' });
});

it('renders Mermaid fences lazily with strict security and keeps copyable source', async () => {
  const source = 'graph TD; Start-->Finish;';
  const { getByRole, getByText } = renderUi(conversation('```mermaid\n' + source + '\n```'));

  const diagram = await waitFor(() => getByRole('img', { name: 'Mermaid diagram' }));

  expect(diagram.querySelector('svg')?.textContent).toBe('Start to finish');
  expect(render).toHaveBeenCalledWith(expect.stringMatching(/^mermaid-/), source + '\n');
  expect(initialize).toHaveBeenCalledWith(
    expect.objectContaining({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      secure: expect.arrayContaining(['securityLevel', 'themeCSS', 'themeVariables']),
    }),
  );
  fireEvent.click(getByText('Diagram source'));
  expect(getByText(source).tagName).toBe('CODE');
  expect(getByRole('button', { name: 'Copy code' })).toBeDefined();
});

it('keeps invalid diagram source visible and reports the failure', async () => {
  render.mockRejectedValue(new Error('Invalid syntax'));
  const { getByText, queryByRole } = renderUi(conversation('```mermaid\ninvalid diagram\n```'));

  await waitFor(() =>
    expect(
      getByText('Could not render Mermaid diagram. Source is shown below.').getAttribute('role'),
    ).toBe('status'),
  );

  expect(getByText('invalid diagram').tagName).toBe('CODE');
  expect(queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();
});

it('does not render ordinary fences or inline code as diagrams', () => {
  const { getByText } = renderUi(conversation('`mermaid`\n\n```js\nconst mermaid = true;\n```'));

  expect(getByText('mermaid').tagName).toBe('CODE');
  expect(getByText('const mermaid = true;').tagName).toBe('CODE');
  expect(render).not.toHaveBeenCalled();
});

it('ignores stale diagram results when streamed source changes', async () => {
  let finishOld!: (result: { svg: string }) => void;
  render.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  const { rerender, getByRole } = renderUi(conversation('```mermaid\ngraph TD; Old-->End;\n```'));
  await waitFor(() => expect(render).toHaveBeenCalledTimes(1));

  rerender(conversation('```mermaid\ngraph TD; New-->End;\n```'));
  const diagram = await waitFor(() => getByRole('img', { name: 'Mermaid diagram' }));
  await act(async () => {
    finishOld({ svg: '<svg><text>Stale result</text></svg>' });
  });

  expect(diagram.textContent).toBe('Start to finish');
  expect(render).toHaveBeenCalledTimes(2);
});
