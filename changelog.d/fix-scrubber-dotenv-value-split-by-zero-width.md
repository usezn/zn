### Fixed
- Both packages now redact the whole value when a zero-width character (U+200B, U+200C, U+200D, U+2060 or U+FEFF)
  splits a secret. Before, the part after the zero-width character could be left readable, for example in a `.env`
  line. When a match stops at a zero-width character inside a token, the redaction now runs to the end of that token.
