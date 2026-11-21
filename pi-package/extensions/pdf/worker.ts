import { readSync, writeFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

import { PDF, type PDFPage, StandardFonts } from "@libpdf/core";

export interface PdfOptions {
  pages?: { first: number; last: number };
  degrees?: 90 | 180 | 270;
  text?: string;
  textPages?: Array<string>;
  fields?: Array<{ name: string; value: string | boolean }>;
}

export interface PdfRequest {
  action: string;
  inputs: Array<{ fd: number; size: number }>;
  output?: number;
  password?: number;
  options: PdfOptions;
}

class PdfError extends Error {}

function readInput(fd: number, size: number) {
  const data = Buffer.alloc(size);
  let offset = 0;

  while (offset < size) {
    const length = readSync(fd, data, offset, size - offset, offset);
    if (!length) throw new PdfError("PDF input changed while it was being read.");
    offset += length;
  }

  return data;
}

function readPassword(fd: number) {
  const bytes = Buffer.alloc(129);
  const size = readSync(fd, bytes, 0, bytes.length, 0);
  const password = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes.subarray(0, size))
    .replace(/\r?\n$/, "");

  if (
    size > 128 ||
    Buffer.byteLength(password) < 1 ||
    Buffer.byteLength(password) > 40 ||
    Array.from(password).some((char) => char.charCodeAt(0) < 32)
  )
    throw new PdfError("Password must contain 1 to 40 UTF-8 bytes without control characters.");
  return password;
}

function checkEncryption(doc: PDF, password?: string) {
  if (password !== undefined) {
    if (!doc.isEncrypted) throw new PdfError("Input PDF is not encrypted.");
    if (!doc.authenticate(password).authenticated) throw new PdfError("Incorrect PDF password.");
  } else if (doc.isEncrypted) {
    throw new PdfError("Input is encrypted. Decrypt it into a new PDF first.");
  }
}

async function loadDocuments(request: PdfRequest, password?: string) {
  const docs: Array<PDF> = [];
  let count = 0;

  for (const { fd, size } of request.inputs) {
    const doc = await PDF.load(readInput(fd, size));
    checkEncryption(doc, password);
    count += doc.getPageCount();
    if (!doc.getPageCount() || count > 500)
      throw new PdfError("PDF inputs must contain 1 to 500 pages in total.");
    docs.push(doc);
  }

  return docs;
}

function selectedPages(doc: PDF, selection?: PdfOptions["pages"]) {
  const { first, last } = selection ?? { first: 1, last: doc.getPageCount() };
  if (last < first || last > doc.getPageCount())
    throw new PdfError("Page range must be ordered and within the document.");
  return Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i);
}

function extractText(doc: PDF, selected: Array<number>) {
  const chunks: Array<string> = [];
  let remainingBytes = 32 * 1024 - 200;
  let remainingLines = 998;

  for (const i of selected) {
    const page = doc.getPage(i)!;
    const text = `Page ${i + 1}:\n${page.extractText({ includeChars: false }).text.trim() || "[No text found]"}\n\n`;
    const lines = text.split("\n");
    const bytes = Buffer.from(lines.slice(0, remainingLines).join("\n"), "utf8");
    chunks.push(new TextDecoder().decode(bytes.subarray(0, remainingBytes), { stream: true }));
    if (bytes.length > remainingBytes || lines.length > remainingLines) {
      chunks.push(
        `\n[Truncated at page ${i + 1}; request a narrower range. A single oversized page may still be truncated.]`,
      );
      break;
    }
    remainingBytes -= bytes.length;
    remainingLines -= lines.length - 1;
  }

  return chunks.join("").trimEnd();
}

function asciiLines(text: string) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^ -~\n]/.test(normalized))
    throw new PdfError("PDF creation and watermarks support printable ASCII and line breaks.");
  return normalized.split("\n");
}

function createPage(doc: PDF, text: string) {
  const lines = asciiLines(text).flatMap((line) => line.match(/.{1,75}/g) ?? [""]);
  if (lines.length > 56)
    throw new PdfError("Text does not fit on the page. Shorten it or use more pages.");
  const page = doc.addPage({ size: "a4" });
  lines.forEach((line, i) =>
    page.drawText(line, {
      x: 48,
      y: page.height - 55 - i * 13,
      size: 11,
      font: StandardFonts.Courier,
    }),
  );
}

function watermark(page: PDFPage, text: string) {
  const lines = asciiLines(text);
  const { x, y, width, height } = page.getCropBox();
  if (
    Math.max(...lines.map((line) => line.length)) * 10.8 > width * 0.9 ||
    lines.length * 22 > height * 0.9
  )
    throw new PdfError("Watermark does not fit on the page.");
  lines.forEach((line, i) =>
    page.drawText(line, {
      x: x + (width - line.length * 10.8) / 2,
      y: y + height / 2 + (lines.length - 1) * 11 - i * 22 - 6,
      size: 18,
      font: StandardFonts.Courier,
      opacity: 0.25,
    }),
  );
}

function fill(doc: PDF, fields: NonNullable<PdfOptions["fields"]>) {
  const form = doc.getForm();
  if (new Set(fields.map(({ name }) => name)).size !== fields.length)
    throw new PdfError("Form field names must be unique.");
  for (const { name, value } of fields) {
    const field = form?.getField(name);
    if (!field) throw new PdfError("One or more named form fields were not found.");
    if (field.isReadOnly()) throw new PdfError("Cannot fill a read-only form field.");
    const target = typeof value === "string" ? form?.getTextField(name) : form?.getCheckbox(name);
    if (!target)
      throw new PdfError("Form fields require strings for text and booleans for checkboxes.");
    setField(form!, name, value);
  }
}

function setField(
  form: NonNullable<ReturnType<PDF["getForm"]>>,
  name: string,
  value: string | boolean,
) {
  if (typeof value === "boolean") {
    const field = form.getCheckbox(name)!;
    if (value) field.check();
    else field.uncheck();
    return;
  }

  const field = form.getTextField(name)!;
  if (field.maxLength && value.length > field.maxLength)
    throw new PdfError("Text value exceeds the form field's length limit.");
  field.setValue(value);
}

async function assemble(action: string, docs: Array<PDF>, options: PdfOptions) {
  const result = PDF.create();
  if (action === "create") {
    options.textPages!.forEach((text) => createPage(result, text));
    return result;
  }
  for (const doc of docs) await result.copyPagesFrom(doc, selectedPages(doc, options.pages));
  return result;
}

function transform(doc: PDF, request: PdfRequest, password?: string) {
  const { action, options } = request;
  if (action === "fill") fill(doc, options.fields!);
  if (action === "encrypt")
    doc.setProtection({ algorithm: "AES-256", userPassword: password, ownerPassword: password });
  if (action === "decrypt") doc.removeProtection({ ignorePermissions: true });
  if (action === "rotate" || action === "watermark") editPages(doc, action, options);
  return doc;
}

function editPages(doc: PDF, action: "rotate" | "watermark", options: PdfOptions) {
  for (const i of selectedPages(doc, options.pages)) {
    const page = doc.getPage(i)!;
    if (action === "rotate")
      page.setRotation(((page.rotation + options.degrees!) % 360) as PDFPage["rotation"]);
    else watermark(page, options.text!);
  }
}

async function run(request: PdfRequest) {
  const { action, options, output } = request;
  const password = request.password === undefined ? undefined : readPassword(request.password);
  const docs = await loadDocuments(request, action === "decrypt" ? password : undefined);
  if (action === "text") return extractText(docs[0], selectedPages(docs[0], options.pages));

  const result = ["create", "merge", "split"].includes(action)
    ? await assemble(action, docs, options)
    : transform(docs[0], request, password);
  const bytes = await result.save({ incremental: false });
  if (bytes.length > 128 * 1024 * 1024) throw new PdfError("PDF output exceeds the 128 MiB limit.");
  writeFileSync(output!, bytes);
  return `${result.getPageCount()} page(s).`;
}

try {
  parentPort!.postMessage({ text: await run(workerData as PdfRequest) });
} catch (error) {
  parentPort!.postMessage({
    error:
      error instanceof PdfError
        ? error.message
        : "PDF processing failed. Check the document, password file, and resource limits.",
  });
}
