import { useState } from 'react';

import { Bell } from 'lucide-react';

import {
  prepareBrowserNotifications,
  supportsBrowserNotifications,
} from '../hooks/useCompletionNotifications.ts';
import { Action } from './actions.tsx';

export function NotificationSettings() {
  const supported = supportsBrowserNotifications();
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : null));
  const [error, setError] = useState('');

  if (!supported) return null;

  async function enable() {
    try {
      const result = await Notification.requestPermission();
      if (result === 'granted') await prepareBrowserNotifications();
      setPermission(result);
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
      {permission === 'granted' && (
        <p role="status" className="text-sm text-muted">
          Notifications are on.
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
