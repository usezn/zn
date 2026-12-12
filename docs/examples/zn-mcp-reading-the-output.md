# Example: reading the output of zn-gate mcp step by step

`zn-gate mcp` runs zn-gate as an MCP server, as described under [MCP servers](../cli.md#mcp-servers) in the command reference. Your agent starts it from its MCP settings and talks to it over standard input and output, so you rarely see what it prints. This page runs it once by hand, sends it a few requests from a file, and explains each line it answers. The command is in the npm package only; the Python package prints a note and exits `2`.

The server names, the client name and the version numbers below are made up or will differ on your computer.

## Step 1: run it as documented

```bash
zn-gate mcp
```

Nothing is printed. The server is not stuck: it waits for one JSON-RPC request per line on its input. Close the input to stop it (Ctrl+D on macOS and Linux, Ctrl+Z then Enter on Windows). It then exits `0`, as the command reference says: it runs until its input is closed, then exits `0`.

The `zn` and `zn-mcp` names start the same program, so `zn-mcp mcp` behaves the same.

## Step 2: send it requests from a file

Save these five lines as `requests.jsonl`. The fifth line is not JSON on purpose, to show the error answer.

```text
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"example-client","version":"0.0.1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"zn_status","arguments":{}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"example_missing_tool","arguments":{}}}
not json
```

Run the server with the file as its input. `ZN_VERBOSE=1` adds the lines that start with `[zn-gate]`; without it they are not printed. The `echo` prints the exit code.

```bash
ZN_VERBOSE=1 zn-gate mcp < requests.jsonl; echo "exit code: $?"
```

In PowerShell, run `Get-Content requests.jsonl | zn-gate mcp` and then `$LASTEXITCODE` (set `$env:ZN_VERBOSE = "1"` first for the `[zn-gate]` lines).

## Step 3: the output

```text
[zn-gate] MCP server listening on stdio (engine: local only)...
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"zn-gate","version":"1.16.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\n  \"package\": \"zn-gate@1.16.0\",\n  \"engine\": \"local-rules\",\n  \"endpoint\": \"none (local only)\",\n  \"rules_version\": \"2026-11-16.34\",\n  \"cloud_enabled\": false,\n  \"leaves_machine\": \"nothing\",\n  \"lifecycle_coverage\": \"bidirectional (prompt, pre-tool-call, post-tool-result)\"\n}"}]}}
{"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"Method or tool 'example_missing_tool' not found"}}
[zn-gate] JSON-RPC parse error: Unexpected token 'o', "not json" is not valid JSON
{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error","data":"Unexpected token 'o', \"not json\" is not valid JSON"}}
exit code: 0
```

The lines that start with `[zn-gate]` go to standard error. The JSON lines go to standard output, which is what the agent reads. Each answer carries the `id` of the request it answers.

## Line by line

### `[zn-gate] MCP server listening on stdio (engine: local only)...`

The server started and reads from standard input ("stdio"). `engine: local only` means every check runs on your computer. With the optional [cloud check](first-cloud-check.md) turned on, it says `local + cloud for analyze_prompt` instead: only the `analyze_prompt` tool then also sends its text, with secrets removed, to the zn cloud.

### The `initialize` answer (`"id":1`)

The agent's first request. The answer says:

- `protocolVersion`: the MCP version both sides use. zn-gate answers with the version the agent asked for when it knows it, otherwise with the newest one it knows.
- `capabilities`: `tools`, the only kind of thing this server offers.
- `serverInfo`: the server's own name, always `zn-gate`, and the installed version. The name you give the server in your agent's settings is only a label. If you added it as `example-guard`, for example with `claude mcp add example-guard -- npx -y zn-gate mcp`, the agent lists it as `example-guard`, and `serverInfo` still says `zn-gate`.

### No answer to `notifications/initialized`

The second request has no `id`. It is a notification: the agent says it is ready, and the server does not answer. That is why there are five requests and only four JSON lines.

### The `zn_status` answer (`"id":2`)

`zn_status` reports the detection engine, the rules version and whether anything leaves the computer. It takes no arguments and changes nothing. The report is a JSON text inside `content`; read on its own, it is:

```json
{
  "package": "zn-gate@1.16.0",
  "engine": "local-rules",
  "endpoint": "none (local only)",
  "rules_version": "2026-11-16.34",
  "cloud_enabled": false,
  "leaves_machine": "nothing",
  "lifecycle_coverage": "bidirectional (prompt, pre-tool-call, post-tool-result)"
}
```

- `package`: the name and version of zn-gate.
- `engine` and `endpoint`: `local-rules` and `none (local only)` mean the checks run on your computer and nothing is called over the network.
- `rules_version`: the version of the detection rules in this install.
- `cloud_enabled` and `leaves_machine`: `false` and `nothing` here. With the cloud check on, `leaves_machine` says that only the text of `analyze_prompt` is sent, with secrets removed first, and that tool results and tool call arguments never leave the computer.
- `lifecycle_coverage`: the three points the tools can check: the prompt (`analyze_prompt`), a tool call before it runs (`check_tool_call`) and a tool result before the agent reads it (`check_tool_result`).

A `tools/list` request (`{"jsonrpc":"2.0","id":4,"method":"tools/list"}`) answers with the four tools and their descriptions: `analyze_prompt`, `check_tool_call`, `check_tool_result` and `zn_status`. What each one checks is in [the two MCP servers of zn-gate](mcp-server-with-zn-gate.md).

### The unknown tool answer (`"id":3`)

`example_missing_tool` is not one of the four tools, so the answer is an `error` instead of a `result`. The code is `-32602` for MCP version 2025-06-18 and later, and `-32601` for older versions or for a call made before `initialize`. The server keeps running.

### `[zn-gate] JSON-RPC parse error: ...` and the `Parse error` answer

The fifth line is not JSON. With `ZN_VERBOSE=1`, the reason goes to standard error. The agent gets an error with code `-32700`, `"id":null` (the server could not read an `id`) and the same reason in `data`. The server keeps running and reads the next line.

### `exit code: 0`

The file ended, so the input was closed and the server stopped with exit code `0`. It exits `0` even though two requests got an error: an error answer is part of the conversation with the agent, not a failure of the command. See [exit codes](../cli.md#exit-codes) for the other commands.

## More

- [`mcp` in the command reference](../cli.md#mcp)
- [The two MCP servers of zn-gate](mcp-server-with-zn-gate.md): how to add the server to Claude Code, Codex CLI, Cursor and OpenCode.
- [Wrap another MCP server with the shield](shield-first-run.md)
