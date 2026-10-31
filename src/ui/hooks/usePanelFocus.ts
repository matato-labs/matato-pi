import { useEffect } from 'react';

export function usePanelFocus(panelId: string | null) {
  useEffect(() => {
    if (!panelId) return;
    const panel = document.getElementById(panelId);
    const controls = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          ':is(a[href], button, input, select, textarea, summary):not(:disabled)',
        ) ?? [],
      );
    controls()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const elements = controls();
      const first = elements[0];
      const last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    panel?.addEventListener('keydown', trap);
    return () => panel?.removeEventListener('keydown', trap);
  }, [panelId]);
}
