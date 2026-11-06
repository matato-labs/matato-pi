import { useLayoutEffect } from 'react';

/** Reveal the field that needs correction after server validation. */
export function useInvalidFocus(errors: Record<string, Array<string>>, formId: string) {
  useLayoutEffect(() => {
    if (!Object.values(errors).some((messages) => messages.length)) return;

    const field = document
      .getElementById(formId)
      ?.querySelector<HTMLElement>('[aria-invalid="true"]');
    field?.focus({ preventScroll: true });
    field?.scrollIntoView?.({ block: 'nearest' });
  }, [errors, formId]);
}
