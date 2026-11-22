import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { PDF } from "@libpdf/core";

import { callTool, loadTools, resultText } from "./toolFixture.ts";

const needsPdf = process.platform !== "linux";

async function pdfWorkspace(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-pdf-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const tools = await loadTools(cwd, ["pdf"]);

  return {
    cwd,
    pdf: (
      tool: string,
      args: Parameters<typeof callTool>[2],
      opts?: Parameters<typeof callTool>[3],
    ) => callTool(tools, `pdf_${tool}`, args, opts),
  };
}

test(
  "PDF transformations preserve originals and return the selected pages",
  { skip: needsPdf },
  async (t) => {
    const { cwd, pdf } = await pdfWorkspace(t);

    resultText(
      await pdf("create", { output: "source.pdf", textPages: ["First page", "Second page"] }),
    );
    const original = await readFile(join(cwd, "source.pdf"));
    resultText(
      await pdf("split", {
        input: "@source.pdf",
        output: "split.pdf",
        pages: { first: 2, last: 2 },
      }),
    );
    resultText(await pdf("merge", { inputs: ["split.pdf", "source.pdf"], output: "merged.pdf" }));
    resultText(
      await pdf("rotate", {
        input: "merged.pdf",
        output: "rotated.pdf",
        degrees: 90,
        pages: { first: 2, last: 2 },
      }),
    );
    resultText(
      await pdf("watermark", {
        input: "rotated.pdf",
        output: "marked.pdf",
        text: "DRAFT\r\nCOPY",
        pages: { first: 3, last: 3 },
      }),
    );

    const text = resultText(await pdf("text", { input: "marked.pdf" }));
    assert.match(
      text,
      /Page 1:\nSecond page\n\nPage 2:\nFirst page\n\nPage 3:\nSecond page\s+DRAFT\nCOPY/,
    );
    const marked = await PDF.load(await readFile(join(cwd, "marked.pdf")));
    assert.deepEqual(
      marked.getPages().map((page) => page.rotation),
      [0, 90, 0],
    );
    assert.match(
      resultText(
        await pdf("split", {
          input: "source.pdf",
          output: "invalid.pdf",
          pages: { first: 2, last: 1 },
        }),
        true,
      ),
      /range.*ordered/i,
    );
    assert.match(
      resultText(
        await pdf("rotate", { input: "source.pdf", output: "source.pdf", degrees: 90 }),
        true,
      ),
      /output already exists/i,
    );
    assert.deepEqual(await readFile(join(cwd, "source.pdf")), original);
    assert.deepEqual((await readdir(cwd)).sort(), [
      "agent",
      "marked.pdf",
      "merged.pdf",
      "rotated.pdf",
      "source.pdf",
      "split.pdf",
    ]);
  },
);

test(
  "PDF text includes its truncation notice within the response limit",
  { skip: needsPdf },
  async (t) => {
    const { cwd, pdf } = await pdfWorkspace(t);
    for (const [name, pages, rows, label] of [
      ["report.pdf", 33, 20, "a".repeat(50)],
      ["rows.pdf", 50, 22, "Row"],
    ] as const) {
      const report = PDF.create();
      const text = Array<string>(rows).fill(label).join("\n");
      Array.from({ length: pages }, () => report.addPage().drawText(text, { x: 48, y: 750 }));
      await writeFile(join(cwd, name), await report.save());
    }

    for (const input of ["report.pdf", "rows.pdf"]) {
      const text = resultText(await pdf("text", { input }));
      assert.match(text, /Truncated.*narrower range/);
      assert.ok(Buffer.byteLength(text) <= 32 * 1024);
      assert.ok(text.split("\n").length <= 1000);
    }
  },
);

test(
  "PDF password files unlock a new copy without echoing passwords",
  { skip: needsPdf },
  async (t) => {
    const { cwd, pdf } = await pdfWorkspace(t);
    const password = "Synthetic $'password";
    const wrong = "Invalid password";
    await writeFile(join(cwd, "password"), `${password}\n`, { mode: 0o600 });
    await writeFile(join(cwd, "wrong"), wrong, { mode: 0o600 });
    resultText(await pdf("create", { output: "source.pdf", textPages: ["Protected\r\ncontent"] }));

    const encrypted = resultText(
      await pdf("encrypt", { input: "source.pdf", output: "locked.pdf", passwordFile: "password" }),
    );
    assert(!encrypted.includes(password));
    assert.match(resultText(await pdf("text", { input: "locked.pdf" }), true), /encrypted/i);
    const rejected = resultText(
      await pdf("decrypt", { input: "locked.pdf", output: "unlocked.pdf", passwordFile: "wrong" }),
      true,
    );
    assert.match(rejected, /incorrect PDF password/i);
    assert(!rejected.includes(wrong));
    await assert.rejects(readFile(join(cwd, "unlocked.pdf")), { code: "ENOENT" });
    const decrypted = resultText(
      await pdf("decrypt", {
        input: "locked.pdf",
        output: "unlocked.pdf",
        passwordFile: "password",
      }),
    );
    assert(!decrypted.includes(password));
    assert.match(resultText(await pdf("text", { input: "unlocked.pdf" })), /Protected\ncontent/);
  },
);

test("PDF tools fill and clear text fields and checkboxes", { skip: needsPdf }, async (t) => {
  const { cwd, pdf } = await pdfWorkspace(t);
  const document = PDF.create();
  const page = document.addPage();
  const form = document.getOrCreateForm();
  await page.drawField(form.createTextField("customer"), { x: 50, y: 100, width: 200, height: 25 });
  await page.drawField(form.createCheckbox("approved"), { x: 50, y: 50, width: 20, height: 20 });
  await writeFile(join(cwd, "form.pdf"), await document.save());

  resultText(
    await pdf("fill", {
      input: "form.pdf",
      output: "filled.pdf",
      fields: [
        { name: "customer", value: "Ada" },
        { name: "approved", value: true },
      ],
    }),
  );
  const filled = (await PDF.load(await readFile(join(cwd, "filled.pdf")))).getForm();
  assert.equal(filled?.getTextField("customer")?.getValue(), "Ada");
  assert.equal(filled?.getCheckbox("approved")?.isChecked(), true);

  resultText(
    await pdf("fill", {
      input: "filled.pdf",
      output: "cleared.pdf",
      fields: [
        { name: "customer", value: "" },
        { name: "approved", value: false },
      ],
    }),
  );
  const cleared = (await PDF.load(await readFile(join(cwd, "cleared.pdf")))).getForm();
  assert.equal(cleared?.getTextField("customer")?.getValue(), "");
  assert.equal(cleared?.getCheckbox("approved")?.isChecked(), false);
});

test(
  "PDF tools reject traversal, symlinks and cancellation without publishing files",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { cwd, pdf } = await pdfWorkspace(t);
    await mkdir(join(cwd, "safe"));
    await symlink(join(cwd, "safe"), join(cwd, "alias"));
    const create = { textPages: ["New PDF"] };

    assert.match(
      resultText(await pdf("create", { ...create, output: "../escape.pdf" }), true),
      /workspace.*traversal/i,
    );
    assert.match(
      resultText(await pdf("create", { ...create, output: "alias/escape.pdf" }), true),
      /without symlinks/i,
    );
    assert.match(
      resultText(await pdf("text", { input: "alias/input.pdf" }), true),
      /without symlinks/i,
    );
    await pdf("create", { ...create, output: "cancelled.pdf" }, { signal: AbortSignal.abort() });
    assert.deepEqual(await readdir(join(cwd, "safe")), []);
    await assert.rejects(readFile(join(cwd, "cancelled.pdf")), { code: "ENOENT" });
  },
);
