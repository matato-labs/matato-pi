import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const memoryTools = new Set(['memorySearch', 'memoryCreate', 'memoryUpdate', 'memoryDelete']);

// Test-only resource fence. Never changes arguments, messages, or results.
export default function budgetExtension(pi: ExtensionAPI) {
  let reserved = 0;
  let disabled: Array<string> = [];

  pi.on('before_agent_start', () => {
    reserved = 0;
    pi.setActiveTools([...new Set([...pi.getActiveTools(), ...disabled])]);
    disabled = [];
  });

  pi.on('tool_call', event => {
    if (!memoryTools.has(event.toolName)) return;
    if (reserved >= 3) return { block: true, reason: 'Acceptance harness memory tool budget exhausted (3 calls)' };
    reserved += 1;
    // Parallel siblings all preflight before execution; reserve now, not on completion.
    if (reserved === 3) {
      disabled = pi.getActiveTools().filter(name => memoryTools.has(name));
      pi.setActiveTools(pi.getActiveTools().filter(name => !memoryTools.has(name)));
    }
  });
}
