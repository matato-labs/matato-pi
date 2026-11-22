import { useEffect, useState } from 'react';

import { Bell } from 'lucide-react';

import {
  prepareBrowserNotifications,
  supportsBrowserNotifications,
} from '../hooks/useCompletionNotifications.ts';
import { Action } from './actions.tsx';

export function NotificationSettings() {
  const supported = supportsBrowserNotifications();
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : null));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supported || permission !== 'granted') return;
    let active = true;

    void prepareBrowserNotifications().then(
      () => {
        if (active) setReady(true);
      },
      () => {
        if (active) setError('Could not enable notifications. Reload Settings to try again.');
      },
    );
    return () => {
      active = false;
    };
  }, [permission, supported]);

  useEffect(() => {
    if (!supported) return;

    function refreshPermission() {
      const current = Notification.permission;
      if (current === permission) return;
      setReady(false);
      setError('');
      setPermission(current);
    }

    window.addEventListener('focus', refreshPermission);
    return () => window.removeEventListener('focus', refreshPermission);
  }, [permission, supported]);

  if (!supported) return null;

  async function enable() {
    try {
      setPermission(await Notification.requestPermission());
      setError('');
    } catch {
      setError('Could not enable notifications. Try again.');
    }
  }

  return (
    <section className="mb-10">
      <h2 className="mb-3 text-xl font-semibold">Bot notifications — this browser</h2>
      <p className="mb-4 text-sm text-muted">
        Get a notification when a bot finishes work while Matato Pi is open in this browser.
      </p>
      {permission === 'default' && (
        <Action label="Enable notifications" icon={Bell} onClick={() => void enable()} />
      )}
      {permission === 'granted' && !error && (
        <p role="status" className="text-sm text-muted">
          {ready ? 'Notifications are on.' : 'Preparing notifications…'}
        </p>
      )}
      {permission === 'denied' && (
        <p role="status" className="text-sm text-muted">
          Allow notifications in your browser’s site settings.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
