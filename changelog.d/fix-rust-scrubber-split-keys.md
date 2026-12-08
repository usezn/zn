### Fixed
- The experimental Rust gateway scrubber now redacts provider keys split in two by a line break (LF or CRLF), an
  escaped line break (`\n`), two strings joined with the same quote (a line break, a `+` or both between them), a
  tab, a no-break space or a Unicode line or paragraph separator. Only the plain line break and the zero-width character match what the Node.js and
  Python packages read; the other cuts are read by the Rust gateway only. It also
  redacts the whole of a secret assignment value that a zero-width character splits. The gateway's own log
  redaction covers the same cases, and `detect_pii_types` reports these keys.
