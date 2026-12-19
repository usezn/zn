### Security
- The Rust engine's local file rule now blocks every file under the `.zn` state folder (`config.json`, keys, logs) and the folder itself, in every home spelling, as the Node hook already did. Before, only `.zn/vault.json` was blocked. Names that only contain the letters (`.znrc`, `my.zn/x`, `.zn-notes.md`) stay allowed.
