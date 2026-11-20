import { Globe, Plus, X } from 'lucide-react';

import { useEffect, useRef, useState } from 'react';

import { userBrowserPartition } from '../../shared/userBrowser.ts';
import { Action } from './actions.tsx';

const loadError = 'Could not open this page. Check the address and try again.';

type BrowserGuest = HTMLWebViewElement & { loadURL: (url: string) => Promise<void> };

function BrowserPage({ active }: { active: boolean }) {
  const view = useRef<BrowserGuest>(null);
  const address = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (active && ready) address.current?.focus();
  }, [active, ready]);

  useEffect(() => {
    const guest = view.current;
    const loaded = () => setReady(true);
    const navigated = (event: Event) => {
      if ('isMainFrame' in event && event.isMainFrame === false) return;
      if ('url' in event && typeof event.url === 'string' && address.current) {
        address.current.value = event.url === 'about:blank' ? '' : event.url;
        setError('');
      }
    };
    const failed = (event: Event) => {
      if (
        'isMainFrame' in event &&
        event.isMainFrame &&
        'errorCode' in event &&
        event.errorCode !== -3
      )
        setError(loadError);
    };

    guest?.addEventListener('dom-ready', loaded);
    guest?.addEventListener('did-navigate', navigated);
    guest?.addEventListener('did-navigate-in-page', navigated);
    guest?.addEventListener('did-fail-load', failed);
    return () => {
      guest?.removeEventListener('dom-ready', loaded);
      guest?.removeEventListener('did-navigate', navigated);
      guest?.removeEventListener('did-navigate-in-page', navigated);
      guest?.removeEventListener('did-fail-load', failed);
    };
  }, []);

  return (
    <div hidden={!active} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
      <form
        className="border-b border-base-content/15 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          const value = address.current?.value.trim();
          if (!value) return;
          const destination = URL.parse(value.includes('://') ? value : `https://${value}`);
          if (!destination || !['http:', 'https:'].includes(destination.protocol)) {
            setError('Enter an HTTP or HTTPS address.');
            return;
          }

          setError('');
          void view.current?.loadURL(destination.href).catch(() => setError(loadError));
        }}
      >
        <input
          ref={address}
          aria-label="Address"
          disabled={!ready}
          placeholder="Enter an address"
          className="w-full rounded-md bg-base-200 px-3 py-2 text-sm"
        />
      </form>
      {error && (
        <p role="alert" className="px-3 py-2 text-sm text-error">
          {error}
        </p>
      )}
      <webview
        ref={view}
        src="about:blank"
        partition={userBrowserPartition}
        className="min-h-0 flex-1"
      />
    </div>
  );
}

/** User-owned browser tabs. Keep guests mounted when the sidebar is hidden. */
export function BrowserSidebar({ open, close }: { open: boolean; close: () => void }) {
  const nextId = useRef(1);
  const [tabs, setTabs] = useState<Array<number>>([]);
  const [active, setActive] = useState<number>();

  function addTab() {
    const id = nextId.current++;
    setTabs([...tabs, id]);
    setActive(id);
  }

  function closeTab(id: number, index: number) {
    const remaining = tabs.filter((tab) => tab !== id);
    setTabs(remaining);
    if (active === id) setActive(remaining[index] ?? remaining[index - 1]);
    if (!remaining.length) close();
  }

  return (
    <aside
      id="browser-sidebar"
      aria-label="Browser sidebar"
      hidden={!open}
      className="col-start-3 row-start-1 flex min-h-0 min-w-0 flex-col border-l border-base-content/15 bg-base-100 [&[hidden]]:hidden max-[900px]:absolute max-[900px]:inset-x-0 max-[900px]:top-16 max-[900px]:bottom-0 max-[900px]:z-10"
    >
      {tabs.length ? (
        <div className="flex h-16 shrink-0 items-center gap-1 border-b border-base-content/15 px-2 min-[900px]:pr-14 max-[900px]:h-12">
          <div
            role="group"
            aria-label="Browser tabs"
            className="flex min-w-0 gap-1 overflow-x-auto"
          >
            {tabs.map((id, index) => (
              <div
                key={id}
                className="flex shrink-0 items-center rounded-md data-[active=true]:bg-base-200"
                data-active={active === id}
              >
                <Action
                  label={`Tab ${id}`}
                  aria-pressed={active === id}
                  icon={Globe}
                  onClick={() => setActive(id)}
                />
                <Action
                  label={`Close tab ${id}`}
                  icon={X}
                  iconOnly
                  onClick={() => closeTab(id, index)}
                />
              </div>
            ))}
          </div>
          <Action label="New browser tab" icon={Plus} iconOnly onClick={addTab} />
        </div>
      ) : (
        <div className="grid flex-1 place-items-center">
          <Action label="Browser" icon={Globe} className="bg-base-200" onClick={addTab} />
        </div>
      )}
      {tabs.map((id) => (
        <BrowserPage key={id} active={open && active === id} />
      ))}
    </aside>
  );
}
