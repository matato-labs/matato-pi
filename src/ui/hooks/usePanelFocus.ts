import { useEffect } from 'react';

function visibleAt(node: HTMLElement, element: HTMLElement): boolean {
  const style = getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')
    return false;
  if (!(node instanceof HTMLDetailsElement) || node.open) return true;

  return !!node.querySelector(':scope > summary')?.contains(element);
}

function visibleControl(element: HTMLElement, panel: HTMLElement): boolean {
  if (element.tabIndex < 0 || element.closest('[hidden], [inert], [aria-hidden="true"]'))
    return false;

  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (!visibleAt(node, element)) return false;
    if (node === panel) break;
  }

  return true;
}

/** Trap Tab inside visible panel controls while the narrow-screen overlay is active. */
export function usePanelFocus(panelId: string | null, initialFocus = true) {
  useEffect(() => {
    if (!panelId) return;

    const panel = document.getElementById(panelId);
    if (!panel) return;

    const controls = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          ':is(a[href], button, input, select, textarea, summary, [data-browser-input]):not(:disabled)',
        ),
      ).filter((element) => visibleControl(element, panel));
    if (initialFocus) controls()[0]?.focus();

    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;

      const elements = controls();
      const first = elements[0];
      const last = elements.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || !panel.contains(document.activeElement))
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !panel.contains(document.activeElement))
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    panel.addEventListener('keydown', trap);

    return () => panel.removeEventListener('keydown', trap);
  }, [panelId, initialFocus]);
}
