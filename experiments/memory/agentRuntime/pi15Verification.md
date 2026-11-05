# Pi 1.5 verification: PASS

Date: 2026-11-05T12:40:52.601507+00:00

Command: `node experiments/memory/agentRuntime/smoke.mjs` (exactly once; 240-second whole-run timeout).

Pi: `1.5.0`; resolved binary `/home/leon/.local/share/mise/installs/pi/1.5.0/pi/pi`; SHA-256 `61a84400938da652ed69aac9c1ad2ca23af3c9bd8cc2f46ce571ed84ae6a35e5`.

Node: `v26.13.0`.

Model: `/home/leon/.t3/worktrees/matato-pi/t3-bc901172/experiments/memory/agentRuntime/.cache/Qwen3-1.7B-Q8_0.gguf`; 1834426016 bytes; SHA-256 `061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a`. Provenance: https://huggingface.co/Qwen/Qwen3-1.7B-GGUF at `90862c4b9d2787eaed51d12237eafdfe7c5f6077`, Apache-2.0.

llama-server: `/home/leon/.t3/worktrees/matato-pi/t3-bc901172/experiments/memory/agentRuntime/.cache/llama-b12125/llama-server`; SHA-256 `46b978511143ab11687741c457d5f383a8b374de97974e252daf21255df214d7`. Source: https://github.com/ggml-org/llama.cpp, release `b12125`, commit `7d516e25e`. Actual version output:

```text
version: 0.9.0-dev (build 12125, commit 7d516e25e)
built with GNU 11.4.0 for Linux x86_64
```

Process: PID 296033, PGID 296033; exit 0; signal None; timeout False.

Fresh fixture code: `SYNTHETIC-a0467931-5cd7-4568-80d5-2b12e779e9e7`. Successful read-tool events: 1. Final stop reason: `stop`. Final text:

```text
The verification code for the synthetic memory experiment is: SYNTHETIC-a0467931-5cd7-4568-80d5-2b12e779e9e7.
```

Cleanup: No residual owned process group. Port 18081 free before/after: true/true. The initial non-reuse bind failed after shutdown. A follow-up `ss -ltnp 'sport = :18081'` showed no listeners, and a bind/listen with SO_REUSEADDR succeeded (same reuse semantics as Node net servers). This was a port check, not a smoke retry. No access to port 18083 or its processes.

Published evidence.json/report.md/sources.json preserved: True. Source/config hashes preserved: True. Before/after hashes, actual binary metadata, full provenance, freshness checks, and successful read-tool events are in `pi15Verification.json`.

stdout: `experiments/memory/agentRuntime/.cache/pi15Verification.stdout.log`

```text
{
  "result": "PASS",
  "model": "qwen3-1.7b-local",
  "endpoint": "http://127.0.0.1:18081",
  "verificationCode": "SYNTHETIC-a0467931-5cd7-4568-80d5-2b12e779e9e7",
  "realTool": "read",
  "toolExecutions": 1,
  "piMs": 20693,
  "totalMs": 22849,
  "usage": [
    {
      "input": 383,
      "output": 67,
      "cacheRead": 1,
      "cacheWrite": 0,
      "reasoning": 0,
      "totalTokens": 451,
      "cost": {
        "input": 0,
        "output": 0,
        "cacheRead": 0,
        "cacheWrite": 0,
        "total": 0,
        "totalFromProvider": false
      }
    },
    {
      "input": 131,
      "output": 51,
      "cacheRead": 380,
      "cacheWrite": 0,
      "reasoning": 0,
      "totalTokens": 562,
      "cost": {
        "input": 0,
        "output": 0,
        "cacheRead": 0,
        "cacheWrite": 0,
        "total": 0,
        "totalFromProvider": false
      }
    }
  ]
}
```

stderr: `experiments/memory/agentRuntime/.cache/pi15Verification.stderr.log`

```text
```

Existing cache logs: `.cache/piSmoke.jsonl`, `.cache/piSmoke.stderr.log`, `.cache/serverSmoke.log`, `.cache/chatSmoke.json`, `.cache/smokeResult.json` (relative to this directory; freshness recorded in JSON).

Ready as 1.7B production-control baseline only, not full production/model acceptance.

No retry, code/config changes, installation, external API calls, or timing comparison.
