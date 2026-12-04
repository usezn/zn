### Fixed
- The experimental Rust gateway scrubber now redacts provider keys split in two by a line break (LF or CRLF), an
  escaped line break (`\n`), two strings joined with the same quote (a line break, a `+` or both between them), a
  tab, a no-break space or a Unicode line or paragraph separator, as the Node.js and Python packages do. It also
  redacts the whole of a secret assignment value that a zero-width character splits. The gateway's own log
  redaction covers the same cases, and `detect_pii_types` reports these keys.
