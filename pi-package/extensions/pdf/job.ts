import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { link, mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const readFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const maxInputBytes = 64 * 1024 * 1024;
let running = false;

interface PdfJob {
  action: string;
  worker: string;
  inputs: Array<string>;
  output?: string;
  passwordFile?: string;
  options: object;
}

function workspaceParts(cwd: string, path: string) {
  const clean = path.startsWith("@") ? path.slice(1) : path;
  const local = relative(cwd, resolve(cwd, clean));

  if (
    !local ||
    clean.split("/").includes("..") ||
    Array.from(clean).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    isAbsolute(local) ||
    local === ".." ||
    local.startsWith("../")
  )
    throw new Error("PDF path must be inside the bot workspace without traversal.");

  return local.split("/");
}

function descriptorPath(file: FileHandle) {
  return `/proc/self/fd/${file.fd}`;
}

async function openParent(root: FileHandle, parts: Array<string>) {
  let parent = root;

  try {
    for (const part of parts.slice(0, -1)) {
      const next = await open(join(descriptorPath(parent), part), dirFlags);
      if (parent !== root) await parent.close();
      parent = next;
    }

    return parent;
  } catch (error) {
    if (parent !== root) await parent.close();
    throw error;
  }
}

async function openInput(root: FileHandle, parts: Array<string>) {
  const parent = await openParent(root, parts);

  try {
    return await open(join(descriptorPath(parent), parts.at(-1)!), readFlags);
  } finally {
    if (parent !== root) await parent.close();
  }
}

function runWorker(
  job: PdfJob,
  files: Array<FileHandle>,
  staged: FileHandle | undefined,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();

  return new Promise<string>((done, fail) => {
    const child = spawn(process.env.MATATO_PI_PDF_PYTHON ?? "python3", ["-I", job.worker], {
      shell: false,
      stdio: ["pipe", "pipe", "ignore", staged?.fd ?? "ignore", ...files.map((file) => file.fd)],
      env: {
        PATH: process.env.PATH,
        TESSDATA_PREFIX: process.env.TESSDATA_PREFIX,
        OMP_THREAD_LIMIT: "1",
      },
    });
    const chunks: Array<Buffer> = [];
    let size = 0;
    let failure: string | undefined;
    const stop = (message: string) => {
      failure ??= message;
      child.kill("SIGKILL");
    };
    const abort = () => stop("PDF operation cancelled.");
    const timer = setTimeout(
      () => stop("PDF operation exceeded its time limit."),
      job.action === "ocr" ? 120_000 : 30_000,
    );

    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", () => {
      failure ??= "Cannot start PDF worker. Install the PDF runtime or set MATATO_PI_PDF_PYTHON.";
    });
    child.stdin!.on("error", () => stop("PDF worker could not accept the request."));
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) stop("PDF worker exceeded its response limit.");
      else chunks.push(chunk);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);

      if (failure) return fail(new Error(failure));
      if (code !== 0 && code !== 2)
        return fail(new Error("PDF worker failed or exceeded a resource limit."));

      const response = Buffer.concat(chunks).toString("utf8").trimEnd();
      if (code === 2) return fail(new Error(response || "PDF operation failed."));
      done(response);
    });
    child.stdin!.end(
      JSON.stringify({ action: job.action, count: job.inputs.length, options: job.options }),
    );
  });
}

function validatePaths(job: PdfJob, cwd: string) {
  const paths = job.inputs.map((path) => workspaceParts(cwd, path));
  const output = job.output && workspaceParts(cwd, job.output);
  const password = job.passwordFile && workspaceParts(cwd, job.passwordFile);
  const extension = (parts: Array<string>) => extname(parts.at(-1)!).toLowerCase();

  if (
    paths.some((parts) => extension(parts) !== ".pdf") ||
    (output && extension(output) !== (job.action === "images" ? ".zip" : ".pdf"))
  )
    throw new Error("Use .pdf document paths and a .zip output for image extraction.");

  return { paths, password, output };
}

async function openDocuments(
  root: FileHandle,
  paths: Array<Array<string>>,
  files: Array<FileHandle>,
) {
  let total = 0;
  for (const parts of paths) {
    const file = await openInput(root, parts);
    files.push(file);
    const info = await file.stat();
    total += info.size;
    if (!info.isFile() || total > maxInputBytes) throw new Error("input limit");
  }
}

async function openPassword(root: FileHandle, parts: Array<string>, files: Array<FileHandle>) {
  const file = await openInput(root, parts);
  files.push(file);
  const info = await file.stat();
  if (!info.isFile() || info.size > 128 || info.mode & 0o077 || info.uid !== process.getuid?.())
    throw new Error("password file permissions or size");
}

async function publish(staged: string, target: string) {
  try {
    // Atomic no-clobber publication also protects input files when calls race.
    await link(staged, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("PDF output already exists; choose a new output path.");
    throw new Error("Could not publish PDF output. The output directory must support hard links.");
  }
}

async function writeOutput(
  root: FileHandle,
  output: Array<string>,
  generate: (file: FileHandle) => Promise<string>,
) {
  const parent = await openParent(root, output).catch(() => {
    throw new Error("PDF output must use an existing workspace directory without symlinks.");
  });
  let temporary: string | undefined;
  let file: FileHandle | undefined;

  try {
    temporary = await mkdtemp(join(descriptorPath(parent), ".pi-pdf-"));
    const staged = join(temporary, "result");
    file = await open(staged, "wx+", 0o600);
    const response = await generate(file);
    await publish(staged, join(descriptorPath(parent), output.at(-1)!));
    return `Created ${output.join("/")}. ${response}`;
  } finally {
    try {
      await file?.close();
      if (temporary) await rm(temporary, { recursive: true, force: true });
    } finally {
      if (parent !== root) await parent.close();
    }
  }
}

async function prepareInputs(
  cwd: string,
  paths: ReturnType<typeof validatePaths>,
  files: Array<FileHandle>,
) {
  try {
    const root = await open(cwd, constants.O_RDONLY | constants.O_DIRECTORY);
    files.push(root);
    await openDocuments(root, paths.paths, files);
    if (paths.password) await openPassword(root, paths.password, files);
    return root;
  } catch {
    throw new Error(
      "PDF paths must use existing directories and regular inputs, without symlinks. Total input limit: 64 MiB. Password files must be private, owned by this user, and at most 128 bytes.",
    );
  }
}

export async function runPdf(job: PdfJob, cwd: string, signal?: AbortSignal) {
  if (process.platform !== "linux") throw new Error("The PDF runtime requires Linux.");
  if (running) throw new Error("Another PDF operation is running. Retry after it finishes.");
  signal?.throwIfAborted();

  const paths = validatePaths(job, cwd);
  const files: Array<FileHandle> = [];
  running = true;

  try {
    const root = await prepareInputs(cwd, paths, files);
    const generate = async (staged?: FileHandle) => {
      const result = await runWorker(job, files.slice(1), staged, signal);
      signal?.throwIfAborted();
      return result;
    };

    return paths.output ? await writeOutput(root, paths.output, generate) : await generate();
  } finally {
    await Promise.allSettled(files.map((file) => file.close()));
    running = false;
  }
}
