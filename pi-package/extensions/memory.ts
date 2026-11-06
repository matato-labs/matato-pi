import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";

import {
  withFileMutationQueue,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const schema = Type.Object(
  {
    path: Type.String({ description: "Markdown path relative to MATATO_PI_MEMORY_DIR." }),
    oldText: Type.String({
      description: "Exact unique text to replace. Empty only to create a missing file.",
    }),
    newText: Type.String({
      description:
        "Replacement text. Empty removes the matched text; an empty result deletes the file.",
    }),
  },
  { additionalProperties: false },
);

async function acquireLock(fd: number, signal?: AbortSignal) {
  signal?.throwIfAborted();

  await new Promise<void>((resolve, reject) => {
    // Linux flock shares the open file description with our fd; closing it releases the lock.
    const child = spawn("flock", ["--exclusive", "--timeout", "10", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd],
      signal,
    });

    child.once("error", () =>
      reject(
        new Error(
          "Memory lock failed or was cancelled; Linux flock is required. No memory was changed.",
        ),
      ),
    );
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("Memory lock timed out or was cancelled. No memory was changed."));
    });
  });
  signal?.throwIfAborted();
}

function validateBotScope(parts: Array<string>, component: RegExp) {
  if (parts[0] !== "bots") return;

  const botId = process.env.MATATO_PI_AGENT_ID;

  if (!botId || !component.test(botId) || parts[1] !== botId)
    throw new Error("Invalid memory path or bot scope.");
}

function validatePath(path: string) {
  const parts = path.split("/");
  const component = /^[A-Za-z0-9_-]+$/;
  const scopeLength = ["global", "bots", "users"].indexOf(parts[0]) + 1;

  if (
    !scopeLength ||
    parts.length <= scopeLength ||
    !/^[A-Za-z0-9_-]+\.md$/.test(parts.at(-1)!) ||
    !parts.slice(0, -1).every((part) => component.test(part))
  )
    throw new Error("Invalid memory path or bot scope.");

  validateBotScope(parts, component);
  return parts;
}

async function prepareTarget(root: string, parts: Array<string>) {
  let target = root;

  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const isDirectory = index < parts.length - 1;

    if (isDirectory) {
      await mkdir(target, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }

    const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });

    if (stat && (stat.isSymbolicLink() || (isDirectory ? !stat.isDirectory() : !stat.isFile()))) {
      throw new Error(
        "Memory paths must be regular files and directories, without symbolic links.",
      );
    }
  }
}

async function mutate(target: string, oldText: string, newText: string, signal?: AbortSignal) {
  const current = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });

  if (
    oldText === ""
      ? current !== undefined
      : current === undefined ||
        !current.includes(oldText) ||
        current.indexOf(oldText, current.indexOf(oldText) + 1) !== -1
  ) {
    throw new Error(
      "Memory conflict: oldText is missing or ambiguous, or the file already exists. Reread and merge; do not overwrite.",
    );
  }

  const next = current === undefined ? newText : current.replace(oldText, () => newText);

  signal?.throwIfAborted();
  if (next === "") {
    if (current !== undefined) await unlink(target);
    return;
  }

  const temporary = join(dirname(target), `.memory-${randomUUID()}.tmp`);

  try {
    const file = await open(temporary, "wx", 0o600);

    try {
      await file.writeFile(next, "utf8");
    } finally {
      await file.close();
    }

    signal?.throwIfAborted();
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export const memoryMutateTool = {
  name: "memoryMutate",
  label: "Mutate memory",
  description:
    "Create, edit, or forget Markdown memory with a cross-process lock and exact-text conflict checks. Uses Linux flock on a local filesystem. One file per call; no multi-file transaction. Read first; preserve unrelated facts.",
  promptSnippet: "Atomically create, edit, or forget Markdown memory",
  promptGuidelines: [
    "Use memoryMutate for ALL memory mutations, never write, edit, or shell commands. If memoryMutate is unavailable or fails, do not fall back to direct writes.",
  ],
  parameters: schema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const configuredRoot = process.env.MATATO_PI_MEMORY_DIR;

    if (!configuredRoot || !isAbsolute(configuredRoot))
      throw new Error("An absolute MATATO_PI_MEMORY_DIR is required.");
    if (process.platform !== "linux") throw new Error("Memory mutations require Linux flock.");

    const parts = validatePath(params.path);
    const root = await realpath(configuredRoot);
    const target = join(root, ...parts);

    return withFileMutationQueue(target, async () => {
      // Never unlink this stable lock inode. Kernel locks survive pauses and release on process exit.
      const lock = await open(
        join(root, ".memory.lock"),
        constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
        0o600,
      );

      try {
        await acquireLock(lock.fd, signal);
        await prepareTarget(root, parts);
        await mutate(target, params.oldText, params.newText, signal);
      } finally {
        await lock.close();
      }

      return {
        content: [{ type: "text" as const, text: "Memory mutation completed." }],
        details: undefined,
      };
    });
  },
} satisfies ToolDefinition<typeof schema>;

export default function (pi: Pick<ExtensionAPI, "registerTool">) {
  pi.registerTool(memoryMutateTool);
}
