import type { Automation } from '../types.ts';

// The upstream scheduler's input contract, with the database record carried to its injected runner.
export type ScheduledAutomation = {
  jobName: string;
  enabled: boolean;
  schedule: string;
  canOverlap: boolean;
  monitor?: boolean;
  record: Automation;
};

export type AutomationConfig = { automations: Array<ScheduledAutomation> };
