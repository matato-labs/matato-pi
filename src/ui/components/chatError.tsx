import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { CircleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

type ReportError = (message: string, voiceSettings?: boolean) => void;

const ChatErrorContext = createContext<ReportError | null>(null);

export const useChatError = () => useContext(ChatErrorContext);

/** Keep inline error state and announce new failures when a conversation is active. */
export function useReportedError() {
  const report = useChatError();
  const [error, setError] = useState('');
  const update = useCallback(
    (message: string, announce = true) => {
      setError(message);
      if (announce && message) report?.(message);
    },
    [report],
  );

  return [error, update] as const;
}

/** One nonblocking alert per conversation. A fresh report restarts the full reading time. */
export function ChatErrorProvider({
  visible = true,
  children,
}: {
  visible?: boolean;
  children: ReactNode;
}) {
  const [error, setError] = useState<{
    message: string;
    voiceSettings?: boolean;
    id: number;
  } | null>(null);
  const active = useRef(visible);
  const report = useCallback<ReportError>((message, voiceSettings) => {
    if (active.current)
      setError((previous) => ({ message, voiceSettings, id: (previous?.id ?? 0) + 1 }));
  }, []);

  useLayoutEffect(() => {
    active.current = visible;
    if (!visible) setError(null);
    return () => {
      active.current = false;
    };
  }, [visible]);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  return (
    <ChatErrorContext.Provider value={report}>
      {children}
      {visible && error && (
        <div
          key={error.id}
          className="pointer-events-none fixed top-3 right-3 z-50 flex max-w-[min(24rem,calc(100vw-1.5rem))] items-start gap-2 rounded-lg border border-error/25 bg-base-100 px-4 py-3 text-sm shadow-lg sm:top-4 sm:right-4"
        >
          <CircleAlert aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-error" />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p role="alert">{error.message}</p>
            {error.voiceSettings && (
              <Link
                to="/settings/voice"
                aria-label="Open speech settings"
                className="pointer-events-auto text-secondary underline"
              >
                Voice settings
              </Link>
            )}
          </div>
        </div>
      )}
    </ChatErrorContext.Provider>
  );
}
