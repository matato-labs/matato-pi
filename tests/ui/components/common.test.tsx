// @vitest-environment jsdom
import { expect, it } from 'vitest';

import {
  CopyButton,
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
} from '../../../src/ui/components/common.tsx';
import { models } from '../../support/ui/fixtures.ts';
import { staticUi } from '../../support/ui/render.tsx';

it('renders error and success feedback and a named loading status', () => {
  expect(
    staticUi(
      <>
        <Feedback error="Could not save changes." notice="Draft recovered." />
        <Loading label="Loading bots…" />
      </>,
    ),
  ).toMatchSnapshot();
});

it('renders a page and a field with linked hint and validation errors', () => {
  expect(
    staticUi(
      <Page title="Bot settings" id="bot-settings">
        <Field label="Name" hint="Choose a unique name." errors={['Name is required.']}>
          <input id="bot-name" defaultValue="" required />
        </Field>
      </Page>,
    ),
  ).toMatchSnapshot();
});

it('renders available and unavailable model choices', () => {
  expect(
    staticUi(
      <select defaultValue="retired/model">
        <ModelOptions models={models} current="retired/model" />
      </select>,
    ),
  ).toMatchSnapshot();
});

it('renders empty default model choices and the copy control', () => {
  expect(
    staticUi(
      <>
        <select>
          <ModelOptions models={[]} current="" defaultLabel="Project default" />
        </select>
        <CopyButton text="A useful reply" />
      </>,
    ),
  ).toMatchSnapshot();
});
