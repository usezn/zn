### Fixed
- Both packages now redact a provider key with a known prefix and length that an escaped line break (a literal
  backslash-n or backslash-r backslash-n, as in a JSON string or a log line) splits into two pieces. The same length
  checks as for a key split by a line break apply, so escaped text after a key-like word is left as it is.
