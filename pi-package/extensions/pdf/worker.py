"""Isolated PDF worker. Only the parent can open workspace paths or publish results."""

import contextlib
import json
import math
import os
from pathlib import Path
import resource
import sys
from types import SimpleNamespace
import zipfile


MIB = 1024 * 1024
MAX_INPUT = 64 * MIB
MAX_PAGES = 500


class PdfError(Exception):
    pass


def read_fd(fd, limit):
    with os.fdopen(fd, "rb") as file:
        data = file.read(limit + 1)
    if len(data) > limit:
        raise PdfError("PDF input exceeds its byte limit.")
    return data


def read_password(fd):
    try:
        password = read_fd(fd, 128).decode("utf-8").removesuffix("\n").removesuffix("\r")
    except UnicodeError:
        raise PdfError("Password file must use UTF-8.") from None
    if not 1 <= len(password.encode("utf-8")) <= 40 or any(ord(c) < 32 for c in password):
        raise PdfError("Password must contain 1 to 40 UTF-8 bytes without control characters.")
    return password


def page_range(doc, options):
    selection = options.get("pages", {"first": 1, "last": len(doc)})
    first, last = selection["first"], selection["last"]
    if not 1 <= first <= last <= len(doc):
        raise PdfError("Page range must be ordered and within the document.")
    return range(first - 1, last)


def page_text(page):
    return page.get_text(sort=True).strip() or "[No text found]"


def page_tables(page):
    return json.dumps([table.extract() for table in page.find_tables().tables], ensure_ascii=False)


def extract(doc, pages, read_page):
    result = []
    size = lines = 0
    for i in pages:
        text = f"Page {i + 1}:\n{read_page(doc[i])}"
        size += len(text.encode("utf-8")) + 2
        lines += text.count("\n") + 2
        if size > 32 * 1024 or lines > 1000:
            notice = f"[Truncated by page {i + 1}; request a narrower range. A single oversized page may still be truncated.]"
            body = "\n\n".join(result) if result else text
            prefix = "\n".join(body.split("\n", 1000)[:998])
            budget = 32 * 1024 - len(notice.encode("utf-8")) - 2
            return prefix.encode("utf-8")[:budget].decode("utf-8", "ignore").rstrip() + "\n\n" + notice
        result.append(text)
    return "\n\n".join(result)


def image_xrefs(doc, pages):
    for i in pages:
        yield from map(lambda image: image[0], doc[i].get_images())


def extract_images(doc, pages, output):
    seen = set()
    count = 0
    with zipfile.ZipFile(output, "w") as archive:
        for xref in image_xrefs(doc, pages):
            if xref in seen:
                continue
            if len(seen) >= 500:
                raise PdfError("Image extraction limit: 500 distinct images.")
            seen.add(xref)
            data = doc.extract_image(xref)
            if data:
                archive.writestr(f"image-{xref}.{data['ext']}", data["image"])
                count += 1
    return f"Extracted {count} images."


def set_text_field(widget, value):
    if widget.text_maxlen and len(value) > widget.text_maxlen:
        raise PdfError("Text value exceeds the form field's length limit.")
    widget.field_value = value
    if not value:
        # Widget.update() skips writing empty text; clear the field before it refreshes the appearance.
        annot = widget._annot.this
        doc = annot.pdf_annot_obj().pdf_get_bound_document()
        doc.pdf_set_annot_field_value(annot, "", 1)


def set_field(widget, value):
    if widget.field_flags & pdf.PDF_FIELD_IS_READ_ONLY:
        raise PdfError("Cannot fill a read-only form field.")
    if widget.field_type == pdf.PDF_WIDGET_TYPE_CHECKBOX and isinstance(value, bool):
        widget.field_value = widget.on_state() if value else "Off"
    elif widget.field_type == pdf.PDF_WIDGET_TYPE_TEXT and isinstance(value, str):
        set_text_field(widget, value)
    else:
        raise PdfError("Form fields require strings for text and booleans for checkboxes.")
    widget.update()


def widgets(doc):
    for page in doc:
        yield from page.widgets()


def fill(doc, fields):
    values = {field["name"]: field["value"] for field in fields}
    if len(values) != len(fields):
        raise PdfError("Form field names must be unique.")
    filled = set()
    for widget in widgets(doc):
        name = widget.field_name
        if name in values:
            set_field(widget, values[name])
            filled.add(name)
    if filled != values.keys():
        raise PdfError("One or more named form fields were not found.")


def write_text(page, box, text, **kwargs):
    if any(not (32 <= ord(char) <= 126 or char == "\n") for char in text):
        raise PdfError("PDF creation and watermarks support printable ASCII and line breaks.")
    if page.insert_textbox(box, text, **kwargs) < 0:
        raise PdfError("Text does not fit on the page. Shorten it or use more pages.")


def tessdata_dir(language):
    configured = os.environ.get("TESSDATA_PREFIX")
    candidates = [Path(configured)] if configured else [
        Path("/usr/share/tessdata"), *Path("/usr/share/tesseract-ocr").glob("*/tessdata")
    ]
    tessdata = next((path for path in candidates if (path / f"{language}.traineddata").is_file()), None)
    if tessdata is None:
        raise PdfError("OCR language data is missing. Install it and set TESSDATA_PREFIX if needed.")
    return str(tessdata)


def ocr(doc, result, language):
    if len(doc) > 50:
        raise PdfError("OCR limit: 50 pages. Split the document first.")
    tessdata = tessdata_dir(language)
    for page in doc:
        width = math.ceil(page.rect.width * 200 / 72)
        height = math.ceil(page.rect.height * 200 / 72)
        if min(width, height) < 1 or width * height > 20_000_000:
            raise PdfError("OCR page exceeds the 20 megapixel render limit.")
        image = page.get_pixmap(dpi=200, colorspace=pdf.csRGB, alpha=False)
        with pdf.open(stream=image.pdfocr_tobytes(language=language, tessdata=tessdata), filetype="pdf") as scanned:
            result.insert_pdf(scanned)


def assemble(action, docs, options, result):
    if action == "merge":
        for source in docs:
            result.insert_pdf(source)
    elif action == "split":
        pages = page_range(docs[0], options)
        result.insert_pdf(docs[0], from_page=pages.start, to_page=pages.stop - 1)
    elif action == "create":
        for text in options["textPages"]:
            page = result.new_page(width=595, height=842)
            write_text(page, pdf.Rect(48, 48, 547, 794), text, fontsize=11)
    else:
        ocr(docs[0], result, options.get("language", "eng"))


def apply(action, doc, options):
    if action == "rotate":
        for i in page_range(doc, options):
            page = doc[i]
            page.set_rotation((page.rotation + options["degrees"]) % 360)
    elif action == "watermark":
        for i in page_range(doc, options):
            page = doc[i]
            width, height = page.cropbox.width, page.cropbox.height
            box = pdf.Rect(width * .05, height * .48, width * .95, height * .95)
            write_text(page, box, options["text"], fontsize=18, align=1, color=(.4, .4, .4), fill_opacity=.25)
    elif action == "fill":
        fill(doc, options["fields"])


def transform(request, docs, password, stack):
    action, options = request["action"], request["options"]
    if action in ("merge", "split", "create", "ocr"):
        result = stack.enter_context(pdf.open())
        assemble(action, docs, options, result)
    else:
        result = docs[0]
        apply(action, result, options)

    encryption = {"encryption": pdf.PDF_ENCRYPT_NONE}
    if action == "encrypt":
        encryption = {"encryption": pdf.PDF_ENCRYPT_AES_256, "owner_pw": password, "user_pw": password}
    with os.fdopen(3, "w+b") as file:
        # PyMuPDF reopens named files; expose only the stream methods for the inherited fd.
        output = SimpleNamespace(write=file.write, seek=file.seek, tell=file.tell, truncate=file.truncate)
        result.save(output, garbage=3, deflate=True, **encryption)
    return f"{len(result)} page(s)."


def check_encryption(doc, action, password):
    encrypted = doc.xref_get_key(-1, "Encrypt")[0] != "null"
    if action == "decrypt":
        if not encrypted:
            raise PdfError("Input PDF is not encrypted.")
        if not doc.authenticate(password):
            raise PdfError("Incorrect PDF password.")
    elif encrypted:
        raise PdfError("Input is encrypted. Decrypt it into a new PDF first.")


def open_documents(request, password, stack):
    docs, remaining = [], MAX_INPUT
    page_count = 0
    for fd in range(4, 4 + request["count"]):
        data = read_fd(fd, remaining)
        remaining -= len(data)
        doc = stack.enter_context(pdf.open(stream=data, filetype="pdf"))
        if not doc.is_pdf:
            raise PdfError("Input is not a PDF document.")
        check_encryption(doc, request["action"], password)
        page_count += len(doc)
        if not len(doc) or page_count > MAX_PAGES:
            raise PdfError("PDF inputs must contain 1 to 500 pages in total.")
        docs.append(doc)
    return docs


def run(request, stack):
    action, count, options = request["action"], request["count"], request["options"]
    password = read_password(4 + count) if action in ("encrypt", "decrypt") else None
    docs = open_documents(request, password, stack)

    if action in ("text", "tables"):
        return extract(docs[0], page_range(docs[0], options), page_text if action == "text" else page_tables)
    if action == "images":
        with os.fdopen(3, "w+b") as output:
            return extract_images(docs[0], page_range(docs[0], options), output)
    return transform(request, docs, password, stack)


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (1024 * MIB, 1024 * MIB))
    resource.setrlimit(resource.RLIMIT_FSIZE, (128 * MIB, 128 * MIB))
    try:
        import pymupdf as pdf
    except ImportError:
        print("PDF runtime is missing. Install PyMuPDF or set MATATO_PI_PDF_PYTHON.")
        sys.exit(2)
    pdf.TOOLS.mupdf_display_errors(False)
    pdf.TOOLS.mupdf_display_warnings(False)
    try:
        # Some library routines print diagnostics; only send our result to Pi.
        with contextlib.ExitStack() as stack, contextlib.redirect_stdout(sys.stderr):
            result = run(json.load(sys.stdin), stack)
    except PdfError as error:
        print(error)
        sys.exit(2)
    except Exception:
        print("PDF processing failed. Check the document, PDF runtime and resource limits.")
        sys.exit(2)
    print(result)
