### Fixed
- Both packages now redact a provider key (AWS, GitHub, GitLab, Stripe, Google, Hugging Face, npm, SendGrid, Twilio,
  OpenAI and others with a known prefix and length) that a single line break (LF or CRLF) splits into a short and a
  long piece, such as a key with its last character on the next line. The line break is joined only when the piece
  before it is shorter than any key of that format and the next line completes it, so ordinary text after a key, a
  markdown list or a next line that starts a `NAME=` assignment is left as it is.
