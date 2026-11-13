// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { ActionTooltip } from '../../../src/ui/components/actionTooltip.tsx';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders the positioned tooltip in the anchor theme portal', () => {
  const anchor = document.createElement('button');
  const { container } = renderUi(<div data-theme="dark" />);
  container.firstElementChild!.append(anchor);
  renderUi(
    <ActionTooltip
      anchor={anchor}
      label="Save bot"
      onMouseEnter={() => {}}
      onMouseLeave={() => {}}
    />,
  );
  expect(markup(container)).toMatchSnapshot();
});
