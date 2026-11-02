import { GroupAdmission, GroupsError } from './admission.js';
import { GroupExecution } from './execution.js';

import type { Group, GroupSend, GroupSnapshot, GroupsDependencies } from './types.js';

export { GroupsError } from './admission.js';
export type {
  Group,
  GroupMessage,
  GroupJob,
  GroupSnapshot,
  GroupSend,
  GroupRequest,
  StoredGroupJob,
  GroupsRepository,
  GroupsDependencies,
} from './types.js';

/** Create persistent group admission and a restart-safe recipient scanner. */
export function createGroups(dependencies: GroupsDependencies) {
  const admission = new GroupAdmission(dependencies);
  const execution = new GroupExecution(dependencies);
  let active = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();

  const scan = (token: number): void => {
    if (!active || token !== generation) return;

    pending = execution
      .tick()
      .catch((error) => {
        dependencies.onError(error instanceof Error ? error : new Error('Group scanner failed'));
      })
      .finally(() => {
        if (!active || token !== generation) return;

        timer = setTimeout(() => scan(token), dependencies.scanIntervalMs ?? 1000);
        timer.unref?.();
      });
  };

  return {
    list: (): Array<Group> => dependencies.repository.list(),
    create: (input: { name: string; agent_ids: Array<number> }): Group => admission.create(input),
    get(id: string): GroupSnapshot {
      // shortcut: snapshots include all retained messages; add cursor pagination for large groups.
      return {
        group: admission.requireGroup(id),
        messages: dependencies.repository.messages(id),
        jobs: dependencies.repository.publicJobs(id),
      };
    },
    archive(id: string, archived: boolean): Group {
      admission.requireGroup(id);
      if (typeof archived !== 'boolean') throw new GroupsError(422, 'Expected archive boolean');

      const now = admission.now();

      dependencies.repository.archive(id, archived ? now : null, now);

      return admission.requireGroup(id);
    },
    send: (id: string, input: GroupSend): { message_id: string } => admission.send(id, input),
    start(): void {
      if (active) return;

      active = true;
      const token = ++generation;
      // A stopped scan may still be draining; do not overlap its session admission.
      void pending.then(() => scan(token));
    },
    async stop(): Promise<void> {
      active = false;
      generation++;
      if (timer) clearTimeout(timer);

      await pending;
    },
  };
}

export type Groups = ReturnType<typeof createGroups>;
