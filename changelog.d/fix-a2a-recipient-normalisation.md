### Security
- Experimental Rust gateway (not distributed): an A2A call (`tasks/send` and the other `tasks/*` methods) now names its
  policy tool `a2a:<action>:<recipient>` with the recipient normalised first (percent-decoded once, Unicode NFKC, blanks
  trimmed and collapsed, lower case, trailing dots removed). Before, another spelling of a denied recipient (other case,
  extra blanks, full-width letters, trailing dot, percent-encoding) got a different name and was not covered by a policy
  written for the canonical name. A recipient with a control or invisible character, or one that is empty once normalised, is
  refused. Write policies with the lower-case canonical name.
