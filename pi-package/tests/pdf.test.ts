import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { callTool, loadTools, resultText } from "./toolFixture.ts";

const python = process.env.MATATO_PI_PDF_PYTHON ?? "python3";
const pdfAvailable =
  process.platform === "linux" && spawnSync(python, ["-I", "-c", "import pymupdf"]).status === 0;
const needsPdf =
  pdfAvailable || (process.platform === "linux" && process.env.MATATO_PI_PDF_PYTHON)
    ? false
    : "Install the optional Linux PDF runtime";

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

function inspect(cwd: string, code: string) {
  return execFileSync(python, ["-I", "-c", code], { cwd, encoding: "utf8" }).trim();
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
        text: "DRAFT",
        pages: { first: 3, last: 3 },
      }),
    );

    const text = resultText(await pdf("text", { input: "marked.pdf" }));
    assert.match(
      text,
      /Page 1:\nSecond page\n\nPage 2:\nFirst page\n\nPage 3:\nSecond page\s+DRAFT/,
    );
    assert.equal(
      inspect(
        cwd,
        'import pymupdf; doc = pymupdf.open("marked.pdf"); print([p.rotation for p in doc])',
      ),
      "[0, 90, 0]",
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
    inspect(
      cwd,
      `import pymupdf
with pymupdf.open() as doc:
    for _ in range(33):
        doc.new_page().insert_text((48, 48), ['a' * 50] * 19 + ['b' * 42])
    doc.save('report.pdf')
with pymupdf.open() as doc:
    page = doc.new_page(height=8000)
    page.insert_text((48, 48), ['Row'] * 1001, fontsize=5)
    doc.save('rows.pdf')`,
    );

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
    resultText(await pdf("create", { output: "source.pdf", textPages: ["Protected content"] }));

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
    assert.match(resultText(await pdf("text", { input: "unlocked.pdf" })), /Protected content/);
  },
);

test(
  "PDF tools extract table cells and images, fill AcroForms, and make scans searchable",
  { skip: needsPdf },
  async (t) => {
    const { cwd, pdf } = await pdfWorkspace(t);
    inspect(
      cwd,
      `
import pymupdf as p
with p.open() as form:
    page = form.new_page()
    for y in (50, 80, 110):
        page.draw_line((50, y), (250, y))
    for x in (50, 150, 250):
        page.draw_line((x, 50), (x, 110))
    for x,y,text in ((55, 70, 'Name'), (155, 70, 'Total'), (55, 100, 'Apples'), (155, 100, '42')):
        page.insert_text((x, y), text)
    field = p.Widget()
    field.field_name = 'customer'
    field.field_type = p.PDF_WIDGET_TYPE_TEXT
    field.rect = p.Rect(50, 150, 250, 180)
    page.add_widget(field)
    form.save('form.pdf')
with p.open() as original, p.open() as scan:
    page = original.new_page(width=360, height=180)
    page.insert_text((25, 90), 'SEARCHABLE SCAN', fontsize=27)
    scan_page = scan.new_page(width=360, height=180)
    scan_page.insert_image(scan_page.rect, pixmap=page.get_pixmap(dpi=200))
    scan.save('scan.pdf')
`,
    );

    assert.match(
      resultText(await pdf("tables", { input: "form.pdf" })),
      /\[\[\["Name", "Total"\], \["Apples", "42"\]\]\]/,
    );
    resultText(
      await pdf("fill", {
        input: "form.pdf",
        output: "filled.pdf",
        fields: [{ name: "customer", value: "Ada" }],
      }),
    );
    assert.equal(
      inspect(
        cwd,
        `import pymupdf; doc = pymupdf.open('filled.pdf'); print(next(doc[0].widgets()).field_value)`,
      ),
      "Ada",
    );
    resultText(
      await pdf("fill", {
        input: "filled.pdf",
        output: "cleared.pdf",
        fields: [{ name: "customer", value: "" }],
      }),
    );
    assert.equal(
      inspect(
        cwd,
        `import pymupdf; doc = pymupdf.open('cleared.pdf'); print(repr(next(doc[0].widgets()).field_value))`,
      ),
      "''",
    );
    resultText(await pdf("images", { input: "scan.pdf", output: "images.zip" }));
    assert.equal(
      inspect(
        cwd,
        `import zipfile; archive = zipfile.ZipFile('images.zip'); print(archive.read(archive.namelist()[0])[:4].hex())`,
      ),
      "89504e47",
    );
    assert.match(resultText(await pdf("text", { input: "scan.pdf" })), /No text found/);
    const ocrConfigured = process.env.MATATO_PI_PDF_PYTHON || process.env.TESSDATA_PREFIX;
    if (
      ocrConfigured ||
      spawnSync("tesseract", ["--list-langs"], { encoding: "utf8" })
        .stdout?.split("\n")
        .includes("eng")
    ) {
      resultText(await pdf("ocr", { input: "scan.pdf", output: "searchable.pdf" }));
      assert.match(resultText(await pdf("text", { input: "searchable.pdf" })), /SEARCHABLE SCAN/i);
    }
  },
);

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
