import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fileURLToPath } from "node:url";

import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

import { runPdf } from "./pdf/job.ts";

const worker = fileURLToPath(new URL("./pdf/worker.py", import.meta.url));
const path = Type.String({ minLength: 1, maxLength: 1024 });
const input = Type.String({ ...path, description: "Existing PDF path in the bot workspace" });
const output = Type.String({
  ...path,
  description: "New output path in the bot workspace; never overwritten",
});
const page = Type.Integer({ minimum: 1, maximum: 500 });
const range = Type.Object({ first: page, last: page }, { additionalProperties: false });
const pages = Type.Optional(range);
const passwordFile = Type.String({
  ...path,
  description:
    "Path to a private (0600) UTF-8 password file in the workspace. Never supply the password in chat or tool arguments.",
});
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });

export default function pdfExtension(pi: ExtensionAPI) {
  function register<const Fields extends Record<string, TSchema>>(
    action: string,
    description: string,
    fields: Fields,
  ) {
    const parameters = Type.Object(fields, { additionalProperties: false });

    pi.registerTool({
      name: `pdf_${action}`,
      label: `PDF ${action}`,
      description: `${description} Paths must be in the bot workspace. Requires the optional PDF runtime.`,
      parameters,
      executionMode: "sequential",
      async execute(...[, params, signal, , ctx]) {
        if (!Value.Check(parameters, params)) throw new Error("Invalid PDF tool options.");

        const { input, inputs, output, passwordFile, ...options } = params as Static<
          typeof parameters
        > & {
          input?: string;
          inputs?: Array<string>;
          output?: string;
          passwordFile?: string;
        };
        const result = await runPdf(
          {
            action,
            worker,
            inputs: inputs ?? (input ? [input] : []),
            output,
            passwordFile,
            options,
          },
          ctx.cwd,
          signal,
        );

        return { content: [{ type: "text", text: result }], details: undefined };
      },
    });
  }

  register(
    "text",
    "Extract PDF text by page (up to 32 KiB and 1,000 lines). Narrow the inclusive, 1-based page range for more.",
    { input, pages },
  );
  register(
    "tables",
    "Detect PDF tables and return rows by page (up to 32 KiB and 1,000 lines). Narrow the inclusive, 1-based page range for more.",
    { input, pages },
  );
  register("merge", "Merge PDFs in the given order into a new PDF.", {
    inputs: Type.Array(input, { minItems: 2, maxItems: 16 }),
    output,
  });
  register(
    "split",
    "Copy an inclusive, 1-based page range into a separate PDF. Repeat for more ranges.",
    { input, output, pages: range },
  );
  register("rotate", "Rotate all or selected pages clockwise by 90, 180 or 270 degrees.", {
    input,
    output,
    pages,
    degrees: Type.Union([Type.Literal(90), Type.Literal(180), Type.Literal(270)]),
  });
  register("watermark", "Add a centered, translucent text watermark to all or selected pages.", {
    input,
    output,
    pages,
    text: text(80),
  });
  register(
    "create",
    "Create a PDF from plain text. Pass one string per page; use newlines for line breaks.",
    { output, textPages: Type.Array(text(4000), { minItems: 1, maxItems: 50 }) },
  );
  register("fill", "Fill named text fields and checkboxes in a PDF AcroForm (not XFA).", {
    input,
    output,
    fields: Type.Array(
      Type.Object(
        { name: text(256), value: Type.Union([text(2000), Type.Literal(""), Type.Boolean()]) },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 100 },
    ),
  });
  register("encrypt", "Encrypt a new copy of a PDF with AES-256 using a private password file.", {
    input,
    output,
    passwordFile,
  });
  register("decrypt", "Decrypt a PDF into a new file using a private password file.", {
    input,
    output,
    passwordFile,
  });
  register("images", "Extract embedded PDF images into a ZIP archive (not page screenshots).", {
    input,
    output,
    pages,
  });
  register(
    "ocr",
    "Convert scanned pages to a searchable PDF with offline Tesseract OCR. Default language: eng.",
    { input, output, language: Type.Optional(Type.String({ pattern: "^[a-z]{3}$" })) },
  );
}
