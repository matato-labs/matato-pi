# Security Policy

## Bot memory boundary

Memory tools expose the caller's private records and shared global records. The server derives the caller from a live bridge credential. Global changes require an explicit grant on the current user message; the grant does not carry to later messages. Only a record's author can update or delete it.

This is application-level authorization, not a process sandbox. The private application has no separate authenticated operator identity. Bots or local programs with arbitrary filesystem or local HTTP access can bypass tool boundaries. Do not use bot memory as a security boundary between untrusted processes or users. Keep the application private.

Deleting a memory removes its retrievable record. It does not erase source transcripts, backups, database remnants, or information already returned to a model.

## Supported Versions

Use this section to tell people about which versions of your project are
currently being supported with security updates.

| Version | Supported          |
| ------- | ------------------ |
| 5.1.x   | :white_check_mark: |
| 5.0.x   | :x:                |
| 4.0.x   | :white_check_mark: |
| < 4.0   | :x:                |

## Reporting a Vulnerability

Use this section to tell people how to report a vulnerability.

Tell them where to go, how often they can expect to get an update on a
reported vulnerability, what to expect if the vulnerability is accepted or
declined, etc.
