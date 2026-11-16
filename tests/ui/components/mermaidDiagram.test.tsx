// @vitest-environment jsdom
import { act, fireEvent, render as renderComponent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { MermaidDiagram } from '../../../src/ui/components/mermaidDiagram.tsx';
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
  let clipboard = '';
  vi.stubGlobal('navigator', {
    clipboard: {
      writeText: async (text: string) => {
        clipboard = text;
      },
    },
  });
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
  fireEvent.click(getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(clipboard).toBe(source + '\n'));
  expect(getByText('Copied').getAttribute('role')).toBe('status');
});

it('keeps invalid diagram source visible and reports the failure', async () => {
  render.mockRejectedValue(new Error('Invalid syntax'));
  vi.stubGlobal('navigator', { clipboard: undefined });
  const { getByText, queryByRole, getByRole } = renderUi(
    conversation('```mermaid\ninvalid diagram\n```'),
  );

  await waitFor(() =>
    expect(
      getByText('Could not render Mermaid diagram. Source is shown below.').getAttribute('role'),
    ).toBe('status'),
  );

  expect(getByText('invalid diagram').tagName).toBe('CODE');
  expect(queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();
  fireEvent.click(getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(getByText('Copy failed').getAttribute('role')).toBe('status'));
  expect(getByText('invalid diagram').tagName).toBe('CODE');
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
  const { rerender, getByRole } = renderComponent(
    <MermaidDiagram source="graph TD; Old-->End;">Old source</MermaidDiagram>,
  );
  await waitFor(() => expect(render).toHaveBeenCalledTimes(1));

  rerender(<MermaidDiagram source="graph TD; New-->End;">New source</MermaidDiagram>);
  await waitFor(() => getByRole('img', { name: 'Mermaid diagram' }));
  await act(async () => {
    finishOld({ svg: '<svg><text>Stale result</text></svg>' });
  });

  expect(getByRole('img', { name: 'Mermaid diagram' }).textContent).toBe('Start to finish');
  expect(render).toHaveBeenCalledTimes(2);
});

it('skips diagram work cancelled before the renderer becomes ready', async () => {
  const { rerender, unmount } = renderUi(conversation('```mermaid\ngraph TD; Old-->End;\n```'));
  rerender(conversation('```mermaid\ngraph TD; New-->End;\n```'));
  unmount();

  await act(async () => {});

  expect(render).not.toHaveBeenCalled();
});

it('keeps simultaneous diagrams separate and ignores completion after unmount', async () => {
  const pending = new Map<string, (result: { svg: string }) => void>();
  render.mockImplementation(
    (_id, source) => new Promise((resolve) => pending.set(source, resolve)),
  );
  const { container, getAllByRole, unmount } = renderUi(
    conversation(
      '```mermaid\ngraph TD; First-->End;\n```\n\n```mermaid\ngraph TD; Second-->End;\n```',
    ),
  );
  await waitFor(() => expect(pending.size).toBe(2));
  await act(async () => {
    pending.get('graph TD; Second-->End;\n')!({ svg: '<svg><text>Second result</text></svg>' });
    pending.get('graph TD; First-->End;\n')!({ svg: '<svg><text>First result</text></svg>' });
  });
  expect(getAllByRole('img', { name: 'Mermaid diagram' }).map((node) => node.textContent)).toEqual([
    'First result',
    'Second result',
  ]);

  unmount();
  const replacement = renderUi(conversation('```mermaid\ngraph TD; Unmounted-->End;\n```'));
  await waitFor(() => expect(pending.size).toBe(3));
  replacement.unmount();
  await act(async () => {
    pending.get('graph TD; Unmounted-->End;\n')!({
      svg: '<svg><text>Unmounted result</text></svg>',
    });
  });
  expect(container.innerHTML).toBe('');
  expect(replacement.container.innerHTML).toBe('');
});

it('routes streamed partial fences to diagrams and returns to plain text when replaced', async () => {
  const streaming = (text: string) => (
    <Transcript
      view={view({
        status: 'working',
        partial: { blocks: { '0': { type: 'text', content: text } } },
      })}
    />
  );
  const { rerender, getByRole, getByText, queryByRole } = renderUi(
    streaming('```mermaid\ngraph TD; Start'),
  );
  await waitFor(() => getByRole('img', { name: 'Mermaid diagram' }));

  rerender(streaming('```mermaid\ngraph TD; Start-->Finish;\n```'));
  await waitFor(() =>
    expect(render).toHaveBeenLastCalledWith(expect.any(String), 'graph TD; Start-->Finish;\n'),
  );
  await waitFor(() => getByRole('img', { name: 'Mermaid diagram' }));

  rerender(streaming('Plain replacement'));
  expect(getByText('Plain replacement')).toBeDefined();
  expect(queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();
});
