// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { DetailsResize } from '../../../src/ui/components/detailsResize.tsx';
import { staticUi } from '../../support/ui/render.tsx';

it.each([320, 900])('renders accessible resize bounds at width %s', (width) => {
  expect(staticUi(<DetailsResize width={width} onResize={() => {}} />)).toMatchSnapshot();
});
