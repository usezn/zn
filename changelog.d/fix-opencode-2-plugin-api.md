### Fixed
- OpenCode 2.x did not load the zn-gate plugin: it runs only plugins written for its own plugin API, so none of zn's checks ran there. The plugin that `zn hooks install opencode` writes now also carries the 2.x hooks (tool calls, tool results and chat messages) and still works on OpenCode 1.x. Run `zn hooks install opencode` again after updating, then restart OpenCode. End-to-end run on OpenCode 2.6.1 and 1.19.3: 0 secret values sent to the model provider.
- `zn-gate check` now says so when OpenCode 2.x is installed and the zn-gate plugin in your OpenCode folder is one that OpenCode 2.x does not load, and tells you to run `zn hooks install opencode` again. The version line under each agent now also reads a version printed as `v2.6.1` or on standard error, which is how OpenCode 2.x prints it.
- An `mcp.servers` entry in the OpenCode configuration that has a type, command or address of its own is now read both as a 1.x server and as a list of 2.x servers, so a server placed next to such a key is not hidden from `zn audit`.

### Changed
- The tested OpenCode version is now 2.6.1.
- On OpenCode 2.x, calls of the new `execute` tool (it runs code) are now checked with the rules for shell commands. Every argument that holds code is checked, and a call with no code zn can read, or with an argument zn does not know, is blocked. This checks the text of the code, not what it does when it runs.
- On OpenCode 2.x, files attached to a message are now checked before the message is sent: the path like a file the agent reads, then the content, or the names in it for a folder. A message with a secret in an attached file is stopped, and so is one with a file zn cannot check (a PDF or another binary file, or over 1 MB of text). Images are sent without a check.
- On OpenCode 2.x, relative paths are checked from the folder of the session, not from the folder the plugin was started in.
- On OpenCode 2.x, the error message of a failed tool call is scrubbed like a tool result, because it can hold what the command printed.
- On OpenCode 2.x, if OpenCode starts the plugin without the hooks it needs, the plugin now fails with an error on standard error instead of loading without its checks, and blocks tool calls when it can.
