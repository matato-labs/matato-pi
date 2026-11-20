# Bot PDF tools

The shared Pi package registers PDF tools for files in the bot workspace. It does not change chat attachments or the upload API. To use a file, place it in the workspace and give the bot its path. Use relative paths, or absolute paths inside that workspace. Symlinks and parent traversal are not supported. Output directories must already exist and support hard links. Outputs are private files and never overwrite existing files.

## Install the optional runtime

On the Linux host running Pi, install Python 3.10+ and PyMuPDF. The extension requires Linux `/proc` to pass file descriptors safely. For example:

```sh
python3 -m venv ~/.local/share/matato-pdf
~/.local/share/matato-pdf/bin/python -m pip install 'PyMuPDF>=1.28.2,<2'
```

Set `MATATO_PI_PDF_PYTHON` to the absolute path of that virtual environment's `bin/python` in the environment that starts Matato Pi. Without it the extension tries `python3` on `PATH`. Restart the host after changing its environment. PyMuPDF is an external dependency, available under AGPL or a commercial license; it is not bundled in the application.

For OCR, use a PyMuPDF build with Tesseract support (the Linux wheels include it) and install language data, such as `tesseract-ocr-eng` on Debian or Ubuntu. When the data is not in `/usr/share/tessdata` or `/usr/share/tesseract-ocr/*/tessdata`, set `TESSDATA_PREFIX` to the directory containing the `.traineddata` files. OCR runs locally.

## Operations and limits

| Tool | Behavior |
| --- | --- |
| `pdf_text`, `pdf_tables` | Extract selectable text or detected tables by page. Table detection is heuristic and works best with visible borders. OCR provides text, not table structure. |
| `pdf_merge`, `pdf_split` | Merge two to sixteen PDFs in order, or copy one contiguous range to a new PDF. Call split again for each additional range. |
| `pdf_rotate`, `pdf_watermark` | Rotate by right angles or overlay a translucent text watermark. |
| `pdf_create` | Create A4 pages from plain text, one string per page. Creation and watermarks use printable ASCII and line breaks. Oversized text is rejected rather than clipped. |
| `pdf_fill` | Fill named AcroForm text fields and checkboxes. XFA, other field types, and read-only fields are not supported. |
| `pdf_encrypt`, `pdf_decrypt` | Write a new AES-256 encrypted copy or a decrypted copy. Encryption uses the same supplied password for the user and owner. Decrypt protected inputs before processing them with other PDF tools. |
| `pdf_images` | Save distinct embedded image objects to a ZIP. Does not extract inline images, composite transparency masks, or rasterize vector drawings. |
| `pdf_ocr` | Rasterize scanned pages at 200 DPI and write a new PDF with a searchable text layer. Specify one installed three-letter language code (default `eng`). Verify text accuracy. OCR does not preserve vector content, forms, links, and other interactive features. |

Page ranges are inclusive and 1-based. Text and table results are limited to 32 KiB and 1,000 lines; narrow the range if a result is truncated. A job can read up to 64 MiB and 500 pages across all inputs and write up to 128 MiB. OCR is limited to 50 pages and 20 megapixels per page. Only one job runs at a time per Pi process. A worker has a 1 GiB address-space limit and a deadline of 30 seconds, or 120 seconds for OCR. These limits are not a sandbox. Keep PyMuPDF up to date and use an isolated host for untrusted PDFs. Editing signed PDFs can invalidate signatures. Page copying does not preserve all document-level metadata, bookmarks, or attachments.

## Password handling

Create a private UTF-8 password file in the workspace outside chat. Set permissions to `0600`; the Pi user must own it. Pass **only the file path** as `passwordFile`. The password must be 1–40 UTF-8 bytes without control characters. One final LF or CRLF is allowed. Do not type the password in a prompt or ask Pi to write it: those actions can store it in transcripts. The PDF tools do not log the password or pass it on the command line. They do not remove the password file, input, or decrypted output. Remove sensitive files when you no longer need them.
