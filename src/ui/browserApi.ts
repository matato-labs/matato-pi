import type {
  BrowserRuntimeScope,
  BrowserState,
  BrowserViewerAdmission,
} from '../shared/browser.ts';

import { request } from './apiRequest.ts';

export const browserPath = (id: string) => `/api/ui/sessions/${encodeURIComponent(id)}/browser`;

export const browserApi = {
  status: (signal?: AbortSignal) =>
    request<{ sessions: Array<string> }>('/api/ui/browser/status', 'GET', undefined, { signal }),
  state: (id: string, signal?: AbortSignal) =>
    request<BrowserState>(browserPath(id), 'GET', undefined, { signal }),
  end: (id: string, scope: BrowserRuntimeScope) =>
    request<void>(`${browserPath(id)}/end`, 'POST', scope),
  openLink: (id: string, url: string, signal: AbortSignal) =>
    request<{ targetId: string }>(`${browserPath(id)}/open`, 'POST', { url }, { signal }),
  closeTab: (id: string, scope: BrowserRuntimeScope & { targetId: string }) =>
    request<void>(`${browserPath(id)}/close-tab`, 'POST', scope),
  admission: (id: string, signal?: AbortSignal) =>
    request<BrowserViewerAdmission>(`${browserPath(id)}/admission`, 'POST', {}, { signal }),
};

export function browserViewUrl(id: string) {
  const url = new URL(`${browserPath(id)}/view`, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
