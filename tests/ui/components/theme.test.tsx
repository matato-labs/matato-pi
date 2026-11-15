// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { ThemePicker, ThemeProvider } from '../../../src/ui/components/theme.tsx';
import { staticUi } from '../../support/ui/render.tsx';

it.each(['light', 'dark'])('renders the %s theme provider and picker', (theme) => {
  localStorage.setItem('matato-pi-theme', theme);
  expect(
    staticUi(
      <ThemeProvider>
        <ThemePicker />
        <p>Workspace content</p>
      </ThemeProvider>,
    ),
  ).toMatchSnapshot();
});

it('renders no picker outside a theme provider', () => {
  expect(staticUi(<ThemePicker />)).toMatchSnapshot();
});
