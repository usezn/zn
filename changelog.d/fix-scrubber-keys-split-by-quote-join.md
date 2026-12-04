### Fixed
- Both packages now redact a provider key with a known prefix and length that is split into two strings joined with
  the same quote: over a line break, with a `+`, or both (`"AKIA..." + "..."`). The same length checks as for a key
  split by a line break apply, so ordinary quoted text and string concatenation are left as they are.
