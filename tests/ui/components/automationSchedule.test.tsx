// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { AutomationSchedule } from '../../../src/ui/components/automationSchedule.tsx';
import { staticUi } from '../../support/ui/render.tsx';

it.each([
  ['daily', '0 9 * * *'],
  ['weekdays', '30 8 * * 1-5'],
  ['weekly', '15 10 * * 2'],
])('renders the %s schedule controls', (_name, schedule) => {
  expect(
    staticUi(<AutomationSchedule schedule={schedule} onChange={() => {}} />),
  ).toMatchSnapshot();
});

it('renders custom cron with a validation error', () => {
  expect(
    staticUi(
      <AutomationSchedule
        schedule="bad cron"
        errors={['Enter a valid cron expression.']}
        onChange={() => {}}
      />,
    ),
  ).toMatchSnapshot();
});
