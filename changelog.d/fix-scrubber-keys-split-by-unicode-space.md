### Fixed
- Both packages now redact a provider key with a known prefix and length that one tab, no-break space (U+00A0), line
  separator (U+2028) or paragraph separator (U+2029) splits into two pieces. The same length checks as for a key split
  by a line break apply, so table columns and text after a key-like word are left as they are.
