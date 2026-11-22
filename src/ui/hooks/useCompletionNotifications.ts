import { useEffect } from 'react';

import { completionNotice, completionsPath } from '../../shared/completionNotice.ts';

const turnIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

declare global {
  interface Window {
    readonly ReactNativeWebView?: { postMessage(message: string): void };
  }
}

export function supportsBrowserNotifications() {
  return (
    !window.desktop &&
    !window.ReactNativeWebView &&
    'Notification' in window &&
    'serviceWorker' in navigator
  );
}

export async function prepareBrowserNotifications() {
  await navigator.serviceWorker.register('/completionWorker.js');
  return navigator.serviceWorker.ready;
}

async function notify(id: string, signal: AbortSignal) {
  if (window.desktop?.notifyBotCompleted) {
    await window.desktop.notifyBotCompleted();
  } else if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage('matato:bot-completed');
  } else if (supportsBrowserNotifications() && Notification.permission === 'granted') {
    const registration = await prepareBrowserNotifications();
    if (signal.aborted) return;
    await registration.showNotification(completionNotice.title, {
      body: completionNotice.body,
      icon: '/avatars/1.webp',
      tag: `bot-completed-${id}`,
    });
  }
}

export function useCompletionNotifications() {
  useEffect(() => {
    const subscription = new AbortController();
    const url = new URL(completionsPath, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;

    function connect() {
      socket = new WebSocket(url);
      socket.onmessage = ({ data }) => {
        if (typeof data === 'string' && turnIdPattern.test(data)) {
          void notify(data, subscription.signal).catch(() => {});
        }
      };
      socket.onclose = () => {
        retry = setTimeout(connect, 5000);
      };
    }

    connect();
    return () => {
      subscription.abort();
      clearTimeout(retry);
      socket.onclose = null;
      socket.onmessage = null;
      socket.close();
    };
  }, []);
}
