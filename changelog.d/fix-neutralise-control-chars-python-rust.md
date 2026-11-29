### Security
- `zn-gate test` (text output), the message of a blocked call, and the GitHub annotations of `zn-gate scan` now show terminal control sequences, C1 controls and text-direction overrides as visible escapes instead of passing them to the terminal. The experimental Rust gateway does the same for the tool name in a denied tool call.
