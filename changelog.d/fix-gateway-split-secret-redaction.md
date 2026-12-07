### Fixed
- The `zn start` gateway now redacts a provider key cut in two by a line break, a tab, a quote join or a Unicode space or zero-width character in a tool call, also when the JSON line writes that character as an escape (`\n`, `\t`, `\uXXXX`, `\"`). Before, such a key went through unchanged in most cases.
- The scrubbing limit of `zn start` is now written down: each JSON-RPC line is scrubbed on its own, so a secret split across two separate lines is not recognised.
