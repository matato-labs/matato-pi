import { memoryTools } from './scoring.mjs';

export function startFencedWorker(start, pi, bridge, observe) {
  let generation = start.generation;
  let completed = 0;
  const worker = pi.start({ ...start, onEvent(event) {
    observe(event);
    // Blocked preflights also end, but did not execute (no durationMs).
    if (event.type === 'tool_execution_end' && memoryTools.includes(event.toolName) && event.durationMs !== undefined) {
      completed += 1;
      if (completed === 3) bridge.revoke(start.session.id, generation);
    }
    start.onEvent(event);
  } });
  return { ...worker, setGeneration(next) {
    generation = next;
    return worker.setGeneration(next);
  } };
}
