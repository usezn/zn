### Fixed
- OpenCode 2.x did not load the zn-gate plugin: it runs only plugins written for its own plugin API, so none of zn's checks ran there. The plugin that `zn hooks install opencode` writes now also carries the 2.x hooks (tool calls, tool results and chat messages) and still works on OpenCode 1.x. Run `zn hooks install opencode` again after updating, then restart OpenCode. End-to-end run on OpenCode 2.6.1 and 1.19.3: 0 secret values sent to the model provider.
- `zn-gate check` now says so when OpenCode 2.x is installed and the zn-gate plugin in your OpenCode folder is one that OpenCode 2.x does not load, and tells you to run `zn hooks install opencode` again. The version line under each agent now also reads a version printed as `v2.6.1` or on standard error, which is how OpenCode 2.x prints it.

### Changed
- The tested OpenCode version is now 2.6.1.
- On OpenCode 2.x, calls of the new `execute` tool (it runs code) are now checked with the rules for shell commands, and a call whose code zn cannot read is blocked. This checks the text of the code, not what it does when it runs.
