### Added
- The npm package's `scan` accepts `--no-fail`: it reports everything and exits `0`, as the Python package already did. A path that does not exist still exits `1`.

### Changed
- The Python package's `scan` reads prompts, docs and configs by default, and no longer reads `.py`, `.ts` and `.js` files unless you pass `--code` or `--all`, as the npm package does. Python therefore scans less by default than before: a folder whose only findings are in source code now exits `0` (it exited `1`). Add `--code` or `--all` to scan source code as before.
- `zn-gate analyze` without text exits `1` in the Python package (it exited `2`), as the npm package does. Exit `2` stays the code for a blocked text.
- `zn-gate check` in the npm package exits `2` when it is given a word it does not know (it ignored the word and ran the check).
