### Fixed
- Both packages now redact a provider key with a known prefix and length that is split inside a JSON string by an
  escaped break: a literal backslash-n, backslash-r backslash-n, backslash-t, or a backslash-u escape of a no-break
  space, a line or paragraph separator or a zero-width character, as these arrive in a tool result. The same length
  checks as for a key split by a line break apply, so escaped text after a key-like word is left as it is.
