# Bot PDF tools

Matato Pi bundles the PDF tools and [LibPDF](https://github.com/LibPDF-js/core) in its Linux package. No separate runtime, system package, or download is required. Attach a PDF in chat or give the bot a path to an existing workspace file.

Chat uploads are saved under `attachments/` in the server's shared workspace. The turn gives the bot the paths, not the contents. Bots with workspace access can read these files. Uploads remain available for follow-ups until you delete them from the workspace.

Use relative paths or absolute paths inside the workspace. Symlinks and parent traversal are not supported. Output directories must exist and support hard links. Outputs are private files and never overwrite existing files.

| Tool                          | Behavior                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf_text`                    | Extract selectable text by page. Scanned documents without a text layer return no text.                                                                                       |
| `pdf_merge`, `pdf_split`      | Merge two to sixteen PDFs in order, or copy one contiguous range to a new PDF. Call split again for each additional range.                                                    |
| `pdf_rotate`, `pdf_watermark` | Rotate by right angles or overlay a translucent text watermark.                                                                                                               |
| `pdf_create`                  | Create A4 pages from plain text, one string per page. Creation and watermarks use printable ASCII and line breaks. Text that does not fit is rejected rather than clipped.    |
| `pdf_fill`                    | Fill named AcroForm text fields and checkboxes. XFA, other field types, and read-only fields are not supported.                                                               |
| `pdf_encrypt`, `pdf_decrypt`  | Write a new AES-256 encrypted copy or a decrypted copy. Encryption uses the supplied password for both user and owner. Decrypt protected inputs before using other PDF tools. |

Table detection, embedded-image extraction, and OCR are not included in this version.

Page ranges are inclusive and 1-based. Text results are limited to 32 KiB and 1,000 lines. Narrow the page range if a result is truncated. A job can read up to 64 MiB and 500 pages across all inputs and write up to 128 MiB. Only one job runs at a time per Pi process. The worker has a 30-second deadline and a 256 MiB V8 old-generation heap limit. These limits are not a sandbox or a total memory cap. Editing a signed PDF can invalidate signatures. Copying pages does not preserve all document-level metadata, bookmarks, or attachments.

## Password handling

Create a private UTF-8 password file in the workspace outside chat. Set permissions to `0600`; the Pi user must own it. Pass **only the file path** as `passwordFile`. The password must be 1–40 UTF-8 bytes without control characters. One final LF or CRLF is allowed. Do not type the password in a prompt or ask Pi to write it: those actions can store it in transcripts. The PDF tools do not log the password or put it on a command line. Remove the password file and any decrypted output when you no longer need them.
