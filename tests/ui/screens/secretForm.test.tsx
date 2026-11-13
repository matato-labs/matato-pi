// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { SecretForm } from '../../../src/ui/screens/secretForm.tsx';
import { secrets } from '../../support/ui/fixtures.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders the empty secret form without stored values', () => {
  expect(staticUi(<SecretForm secrets={secrets} reload={() => {}} />)).toMatchSnapshot();
});

it('renders confirmation before replacing an existing secret', () => {
  const { container } = renderUi(<SecretForm secrets={secrets} reload={() => {}} />);
  fireEvent.change(screen.getByLabelText('Secret name'), { target: { value: 'SEARCH_API_KEY' } });
  fireEvent.change(screen.getByLabelText('Secret value'), {
    target: { value: 'test-placeholder' },
  });
  fireEvent.submit(container.querySelector('form')!);
  expect(markup(container)).toMatchSnapshot();
});

it('renders validation feedback for an empty name', () => {
  const { container } = renderUi(<SecretForm secrets={[]} reload={() => {}} />);
  fireEvent.submit(container.querySelector('form')!);
  expect(markup(container)).toMatchSnapshot();
});
