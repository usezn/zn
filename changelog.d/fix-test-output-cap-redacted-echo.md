### Fixed
- `zn-gate test` no longer prints the whole input back on the "DLP Alert" line. The redacted echo is cut to 200 characters
  with a count of the rest, and the DLP Alert, Rule and Reason lines wrap to the terminal width (80 columns when piped)
  with the continuation lines indented. The cut is made on the redacted text, so no part of a secret is shown.
