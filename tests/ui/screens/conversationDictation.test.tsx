// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { openConversation, pendingResponse } from '../../support/ui/conversation.tsx';
import { snapshot } from '../../support/ui/fixtures.ts';
import { renderUi } from '../../support/ui/render.tsx';
import { controlSession } from '../../support/ui/socket.ts';

function microphone(data = new Blob(['audio bytes'])) {
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] });
  vi.stubGlobal(
    'navigator',
    Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }),
  );
  let chunk: (data: Blob) => void = () => {};
  class BrowserRecorder {
    static isTypeSupported = (type: string) => type === 'audio/webm';
    mimeType = 'audio/webm;codecs=opus';
    state = 'inactive';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
      chunk = (data) => this.ondataavailable?.({ data });
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', BrowserRecorder);
  return { getUserMedia, stopTrack, chunk: (data: Blob) => chunk(data) };
}

it('transcribes raw audio into the latest editable draft without sending a turn', async () => {
  const mic = microphone();
  const response = pendingResponse();
  openConversation();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Plan' } });
  const toolbar = input.parentElement!;
  expect(toolbar.nextElementSibling).toBeNull();
  const dictate = within(toolbar).getByRole('button', {
    name: 'Dictate',
    description: /sends audio to your speech provider/i,
  });
  await userEvent.click(dictate);
  expect(within(toolbar).getByRole('button', { name: 'Cancel dictation' })).toBeTruthy();
  await userEvent.click(
    within(toolbar).getByRole('button', { name: 'Stop recording', description: /2 minutes/ }),
  );
  expect(screen.getByRole('button', { name: 'Transcribing' })).toBeTruthy();
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  const [path, upload] = response.request.mock.calls[0]!;
  expect(path).toBe('/api/ui/speech/transcriptions');
  expect(upload).toMatchObject({
    method: 'POST',
    headers: { 'Content-Type': 'audio/webm;codecs=opus' },
  });
  expect(upload?.body).toBeInstanceOf(Blob);
  expect(upload?.body).toHaveProperty('size', 11);

  fireEvent.change(input, { target: { value: 'Plan a trip to' } });
  await act(async () => response.resolve(Response.json({ text: 'Berlin.' })));
  expect(input.value).toBe('Plan a trip to Berlin.');
  expect(response.request).toHaveBeenCalledTimes(1);
  expect(within(screen.getByRole('log')).queryByText('Plan a trip to Berlin.')).toBeNull();
});

it('preserves the draft when the microphone is denied or the gateway needs setup', async () => {
  const mic = microphone();
  mic.getUserMedia.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
  const response = pendingResponse();
  openConversation();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Existing plan' } });
  await userEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/allow microphone access/i);
  expect(response.request).not.toHaveBeenCalled();
  expect(input.value).toBe('Existing plan');

  await userEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));
  await act(async () =>
    response.resolve(
      Response.json({ error: 'Set OPENAI_API_KEY in Settings → Voice.' }, { status: 503 }),
    ),
  );
  expect(screen.getByRole('alert').textContent).toMatch(/OPENAI_API_KEY/);
  expect(screen.getByRole('link', { name: 'Open speech settings' }).getAttribute('href')).toBe(
    '/settings/voice',
  );
  expect(input.value).toBe('Existing plan');
});

it('cancels the upload when the conversation changes and ignores its late transcript', async () => {
  microphone();
  const response = pendingResponse();
  const sockets = controlSession();
  const conversation = (id: string) => <Conversation key={id} id={id} onMetadata={() => {}} />;
  const ui = renderUi(conversation('trip'));
  act(() => sockets[0]!.emit({ type: 'snapshot', ...snapshot() }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'My notes' },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));

  ui.rerender(conversation('other'));
  act(() => sockets[1]!.emit({ type: 'snapshot', ...snapshot() }));
  expect(response.request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => response.resolve(Response.json({ text: 'Late transcript' })));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('');
  expect(localStorage.getItem('pi-draft:trip')).toBe('My notes');
});

it('releases a microphone granted after cancellation without uploading audio', async () => {
  const mic = microphone();
  let grant!: () => void;
  mic.getUserMedia.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = () => resolve({ getTracks: () => [{ stop: mic.stopTrack }] });
    }),
  );
  const response = pendingResponse();
  openConversation();
  await userEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await userEvent.click(screen.getByRole('button', { name: 'Cancel dictation' }));
  await act(async () => grant());
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Dictate' })).toBeTruthy();
  expect(response.request).not.toHaveBeenCalled();
});

it('stops at two minutes and refuses to upload a recording over 10 MiB', async () => {
  const mic = microphone();
  const response = pendingResponse();
  openConversation();
  vi.useFakeTimers();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(119_999));
  expect(screen.getByRole('button', { name: 'Stop recording' })).toBeTruthy();
  expect(response.request).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('button', { name: 'Transcribing' })).toBeTruthy();
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  await act(async () => response.resolve(Response.json({ text: '' })));
  expect(screen.getByRole('alert').textContent).toMatch(/no speech/i);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  });
  await act(async () => {
    mic.chunk(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]));
  });
  expect(screen.getByRole('alert').textContent).toMatch(/10 MiB/);
  expect(response.request).toHaveBeenCalledOnce();
  expect(mic.stopTrack).toHaveBeenCalledTimes(2);
});
