// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';

import { DetailsResize } from '../../../src/ui/components/detailsResize.tsx';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

function BrowserResize() {
  const [width, setWidth] = useState(600);
  return <DetailsResize variant="browser" width={width} onResize={setWidth} />;
}

it('resizes Browser by keyboard beyond Details limits and constrains it after viewport shrink', () => {
  vi.stubGlobal('innerWidth', 1600);
  renderUi(<BrowserResize />);
  const separator = screen.getByRole('separator', { name: 'Resize browser' });
  expect(separator.getAttribute('aria-controls')).toBe('browser-panel');
  fireEvent.keyDown(separator, { key: 'End' });
  expect(separator.getAttribute('aria-valuenow')).toBe('1128');
  fireEvent.keyDown(separator, { key: 'Home' });
  expect(separator.getAttribute('aria-valuenow')).toBe('320');
  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  expect(separator.getAttribute('aria-valuenow')).toBe('336');
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(separator.getAttribute('aria-valuenow')).toBe('320');
  fireEvent.keyDown(separator, { key: 'End' });

  vi.stubGlobal('innerWidth', 1000);
  act(() => window.dispatchEvent(new Event('resize')));
  expect(separator.getAttribute('aria-valuenow')).toBe('528');
  expect(separator.getAttribute('aria-valuemax')).toBe('528');
});

it.each([320, 900])('renders accessible resize bounds at width %s', (width) => {
  expect(staticUi(<DetailsResize width={width} onResize={() => {}} />)).toMatchSnapshot();
});
