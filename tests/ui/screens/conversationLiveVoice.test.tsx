// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { mountConversation, openConversation } from '../../support/ui/conversation.tsx';
import { snapshot, view } from '../../support/ui/fixtures.ts';

const button = (name: string) => screen.getByRole('button', { name });
const panel = () => within(screen.getByRole('region', { name: 'Live voice' }));

function audioDevices() {
  const stop = vi.fn();
  const microphone = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
  vi.stubGlobal(
    'navigator',
    Object.create(navigator, {
      mediaDevices: { value: { getUserMedia: microphone } },
      onLine: { value: true },
    }),
  );
  const stopAudio = vi.fn();
  let emit: ((event: object) => void) | undefined;
  class Worklet {
    port = { onmessage: null as ((event: object) => void) | null, close: vi.fn() };
    connect() {
      return this;
    }
    disconnect() {}
    constructor() {
      emit = (event) => this.port.onmessage?.(event);
    }
  }
  class Context {
    sampleRate = 48_000;
    currentTime = 1;
    state = 'running';
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {
      this.state = 'closed';
    };
    createMediaStreamSource() {
      return { connect: (target: Worklet) => target, disconnect() {} };
    }
    createBuffer(_channels: number, size: number, rate: number) {
      const data = new Float32Array(size);
      return { duration: size / rate, getChannelData: () => data };
    }
    createBufferSource() {
      return { start() {}, stop: stopAudio, connect() {}, disconnect() {} };
    }
  }
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', Worklet);

  function frames(level: number, count: number) {
    const pcm = new Int16Array(1024).fill(level ? 2000 : 0);
    act(() => {
      for (let index = 0; index < count; index++) emit?.({ data: { pcm, level } });
    });
  }
  return {
    stop,
    stopAudio,
    microphone,
    speech: () => frames(0.06, 20),
    silence: () => frames(0, 27),
  };
}

async function startVoice() {
  fireEvent.click(button('Open live voice'));
  await act(async () => fireEvent.click(button('Start voice')));
}

function bufferedAudio(signal?: AbortSignal | null) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new Uint8Array(4800).fill(20));
        signal?.addEventListener('abort', () => stream.error(new Error('Audio canceled')), {
          once: true,
        });
      },
    }),
    { headers: { 'content-type': 'application/octet-stream' } },
  );
}

it('interrupts audio and accepts the next voice message without canceling bot work or approving a tool', async () => {
  const devices = audioDevices();
  const socket = openConversation();
  const submissions: Array<string> = [];
  const request = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url);
    if (path.endsWith('/transcriptions'))
      return Response.json({ text: submissions.length ? 'Book that trip.' : 'Where can we go?' });
    if (init?.method === 'PUT') {
      submissions.push((JSON.parse(String(init.body)) as { message: string }).message);
      return Response.json({ turn_id: String(submissions.length), status: 'queued' });
    }
    if (path.endsWith('?wait=1')) {
      if (submissions.length === 2) return new Promise(() => {});
      return Response.json({ turn_id: '1', status: 'completed', reply: 'You could go to Berlin.' });
    }
    if (path.endsWith('/live-playback')) return bufferedAudio(init?.signal);
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal('fetch', request);

  await startVoice();
  devices.speech();
  devices.silence();
  expect(await panel().findByText('Speaking')).toBeTruthy();
  devices.speech();
  expect(devices.stopAudio).toHaveBeenCalledOnce();
  expect(devices.stop).not.toHaveBeenCalled();
  expect(panel().getByRole('status').textContent).toContain('tool actions are not canceled');
  devices.silence();
  await panel().findByText(/Processing · Speak/);
  expect(submissions).toEqual(['Where can we go?', 'Book that trip.']);

  act(() =>
    socket.emit({
      type: 'change',
      sequence: 2,
      change: {
        fields: {
          queue: { steering: [], followUp: ['Book that trip.'] },
          queued_turns: [{ id: '2', message: 'Book that trip.' }],
        },
      },
    }),
  );
  expect(panel().getByRole('status').textContent).toContain('Voice message queued');
  const count = request.mock.calls.length;
  devices.speech();
  devices.silence();
  expect(request.mock.calls).toHaveLength(count);

  act(() =>
    socket.emit({
      type: 'change',
      sequence: 3,
      change: {
        fields: {
          queue: { steering: [], followUp: [] },
          queued_turns: [],
          status: 'waiting_for_input',
          tool_running: true,
          dialog: { id: 'booking', method: 'confirm', title: 'Confirm booking?' },
        },
      },
    }),
  );
  expect(panel().getByRole('status').textContent).toContain('Speech does not answer');
  devices.speech();
  devices.silence();
  expect(request.mock.calls).toHaveLength(count);
  fireEvent.click(button('Mute voice'));
  expect(panel().getByRole('status').textContent).toContain('Muted');
  expect(devices.stop).toHaveBeenCalledOnce();
  const wait = request.mock.calls.findLast(([path]) => String(path).endsWith('?wait=1'));
  expect(wait?.[1]?.signal?.aborted).toBe(true);
  expect(screen.getByText('Confirm booking?')).toBeTruthy();
  await act(async () => fireEvent.click(button('Confirm')));
  expect(
    request.mock.calls.filter(
      ([url, init]) => init?.method === 'POST' && String(url).includes('/sessions/'),
    ),
  ).toEqual([
    [
      expect.stringContaining('/trip/respond'),
      expect.objectContaining({
        body: JSON.stringify({ type: 'extension_ui_response', id: 'booking', confirmed: true }),
      }),
    ],
  ]);
  await act(async () => socket.emit({ type: 'snapshot', ...snapshot({ sequence: 4 }) }));
  fireEvent.click(button('End voice'));
  const textbox = screen.getByRole('textbox', { name: 'Message' });
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Follow up in text.' } });
  await act(async () => fireEvent.click(button('Send')));
  expect(request.mock.calls.at(-1)).toMatchObject([
    '/api/ui/sessions/trip/command',
    { body: JSON.stringify({ type: 'prompt', message: 'Follow up in text.' }) },
  ]);
});

it('recovers ambiguous delivery on reconnect with a receipt read and ignores the stale acknowledgement', async () => {
  const devices = audioDevices();
  const { rendered, sockets } = mountConversation();
  let acknowledge!: (response: Response) => void;
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/transcriptions')) return Response.json({ text: 'Spoken once.' });
    if (init?.method === 'PUT')
      return new Promise((resolve) => {
        acknowledge = resolve;
      });
    return Response.json({ turn_id: 'saved', status: 'completed', reply: 'Already in the chat.' });
  });
  vi.stubGlobal('fetch', request);

  await startVoice();
  devices.speech();
  devices.silence();
  await vi.waitFor(() => expect(request.mock.calls.at(-1)?.[1]?.method).toBe('PUT'));
  const put = request.mock.calls.at(-1)!;
  vi.useFakeTimers();
  act(() => sockets[0]!.close());
  expect(panel().getByRole('status').textContent).toContain('Disconnected');
  expect(put[1]?.signal?.aborted).toBe(true);
  expect(devices.stop).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  act(() =>
    sockets[1]!.emit({
      type: 'snapshot',
      ...snapshot({
        sequence: 4,
        view: view({
          messages: [{ role: 'user', content: 'Spoken once.' }],
        }),
      }),
    }),
  );
  await act(async () => fireEvent.click(button('Resume voice')));
  expect(panel().getByRole('status').textContent).toContain('Voice message found');
  expect(request.mock.calls.at(-1)).toMatchObject([put[0], { method: 'GET' }]);
  expect(within(screen.getByRole('log')).getAllByText('Spoken once.')).toHaveLength(1);

  rendered.unmount();
  await act(async () =>
    acknowledge(Response.json({ turn_id: 'saved', status: 'completed', reply: 'Stale reply.' })),
  );
  expect(devices.stop).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['POST', 'PUT', 'GET']);
});

it('explains microphone denial, then releases a late permission grant after leaving the conversation', async () => {
  const devices = audioDevices();
  devices.microphone.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
  openConversation();
  const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected request'));
  vi.stubGlobal('fetch', request);

  await startVoice();
  expect(panel().getByRole('status').textContent).toContain('Microphone access was denied');
  const textbox = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(textbox, { target: { value: 'Keep my draft.' } });
  let grant!: () => void;
  devices.microphone.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = () => resolve({ getTracks: () => [{ stop: devices.stop }] });
    }),
  );
  fireEvent.click(button('Resume voice'));
  act(() => window.dispatchEvent(new Event('pagehide')));
  await act(async () => grant());
  expect(devices.stop).toHaveBeenCalledOnce();
  expect(textbox).toHaveProperty('value', 'Keep my draft.');
  expect(request).not.toHaveBeenCalled();
});
