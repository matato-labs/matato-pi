import { expect, test } from 'vitest';

import { content } from '../../../src/domain/botMessages/validation.ts';

test('consultation and completion constraints remain in the message', () => {
  expect(
    content({
      bot_ids: ['2'],
      message: 'Review the plan.',
      consult: true,
      done_when: 'Report risks.',
    }),
  ).toBe(
    'Consultation only: answer from existing knowledge; take no actions.\nReview the plan.\nDone when: Report risks.',
  );
});
