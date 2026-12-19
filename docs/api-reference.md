# zn-gate API Reference

For a short guide to calling the HTTP API from curl, Python or Node.js, see the [API quickstart](api-quickstart.md).

A live check of the API and any published incident notes are on the [status page](https://usezn.com/status/); the public `https://api.usezn.com/health` endpoint answers HTTP 200 when the API is up.

## Table of contents

- [Node.js (`zn-gate`)](#nodejs-zn-gate)
  - [`evaluate(text, options)`](#evaluatetext-options)
  - [`analyze(text, options)`](#analyzetext-options)
  - [`analyzeLocal(text, options)`](#analyzelocaltext-options)
  - [`isCloudEnabled(options)`](#iscloudenabledoptions)
  - [`usesStoredKey(options)`](#usesstoredkeyoptions)
  - [`usableApiKey(value)`](#usableapikeyvalue)
  - [`longInputMode(options)`](#longinputmodeoptions)
  - [`resolveEndpoint(options, flags)`](#resolveendpointoptions-flags)
  - [Constants](#constants)
  - [`sanitizeToolResult(toolName, content, options)`](#sanitizetoolresulttoolname-content-options)
  - [`redactSecrets(text)`](#redactsecretstext)
  - [`checkToolResult(toolName, content, options)`](#checktoolresulttoolname-content-options)
  - [`checkCommand(command)`](#checkcommandcommand)
  - [`checkToolCall(toolName, args, options)`](#checktoolcalltoolname-args-options)
  - [`guardTool(fn, options)`](#guardtoolfn-options)
  - [`GuardBlockError`](#guardblockerror)
  - [`sanitizeToolResult`, `redactSecrets`, `verifyEvidenceLedger` and `logEvidence`](#sanitizetoolresult-redactsecrets-verifyevidenceledger-and-logevidence)
  - [`logEvidence(event, filePath, options)`](#logevidenceevent-filepath-options)
  - [`verifyEvidenceLedger(filePath)`](#verifyevidenceledgerfilepath)
- [Python (`zn-gate`)](#python-zn-gate)
  - [`evaluate(text: str, strict: bool | None = None) -> Assessment`](#evaluatetext-str-strict-bool--none--none---assessment)
  - [`@guard(on_block='raise'|'return'|'custom', fallback=None, check_args=True, check_result=False, mask_secrets=False, callback=None, block_truncated=False)`](#guardon_blockraisereturncustom-fallbacknone-check_argstrue-check_resultfalse-mask_secretsfalse-callbacknone-block_truncatedfalse)
  - [`GuardBlockError(assessment, target='', payload=None)`](#guardblockerrorassessment-target-payloadnone)
  - [`check_tool_call(tool_name: str, arguments: Any = None, strict: bool | None = None, block_truncated: bool = False) -> Assessment`](#check_tool_calltool_name-str-arguments-any--none-strict-bool--none--none-block_truncated-bool--false---assessment)
  - [`check_tool_result(result: Any, block_truncated: bool = False, strict: bool | None = None, allow_truncated: bool = False) -> Assessment`](#check_tool_resultresult-any-block_truncated-bool--false-strict-bool--none--none-allow_truncated-bool--false---assessment)
  - [`check_command(command: str) -> Assessment`](#check_commandcommand-str---assessment)
  - [`normalize_input(text: str) -> tuple[str, str]`](#normalize_inputtext-str---tuplestr-str)
  - [`redact_secrets(text: str) -> tuple[str, list[dict]]`](#redact_secretstext-str---tuplestr-listdict)
  - [`sanitize_tool_result(tool_or_result, content=None, mask_secrets=True, block_truncated=False, strict=None, allow_truncated=False)`](#sanitize_tool_resulttool_or_result-contentnone-mask_secretstrue-block_truncatedfalse-strictnone-allow_truncatedfalse)
  - [`analyze(input_text, api_key=None, endpoint=None, timeout=None, local_only=False, long_input=None, **kwargs) -> dict`](#analyzeinput_text-api_keynone-endpointnone-timeoutnone-local_onlyfalse-long_inputnone-kwargs---dict)
  - [`analyze_cloud(input_text, api_key, endpoint_url=None, timeout=4.0, long_input=None) -> dict`](#analyze_cloudinput_text-api_key-endpoint_urlnone-timeout40-long_inputnone---dict)
  - [`is_cloud_enabled(api_key: str | None = None, local_only: bool = False) -> bool`](#is_cloud_enabledapi_key-str--none--none-local_only-bool--false---bool)
  - [`resolve_endpoint(options: dict | None = None) -> str`](#resolve_endpointoptions-dict--none--none---str)
  - [`log_evidence(event: dict, file_path: str = EVIDENCE_FILE, lock_wait: float = 2.0) -> dict | None`](#log_evidenceevent-dict-file_path-str--evidence_file-lock_wait-float--20---dict--none)
  - [`verify_evidence_ledger(file_path: str = EVIDENCE_FILE) -> dict`](#verify_evidence_ledgerfile_path-str--evidence_file---dict)
  - [`get_evidence_stats(file_path: str = EVIDENCE_FILE, limit: int = 50) -> dict`](#get_evidence_statsfile_path-str--evidence_file-limit-int--50---dict)
  - [`export_evidence_ledger(file_path: str | None = None, format: str = 'jsonl') -> dict`](#export_evidence_ledgerfile_path-str--none--none-format-str--jsonl---dict)
  - [`export_agent_actions(file_path: str | None = None, *, format: str = 'json', agent: str | None = None, action: str | None = None, since: str | None = None, until: str | None = None, include_preview: bool = False, max_rows: int = 50000) -> dict`](#export_agent_actionsfile_path-str--none--none--format-str--json-agent-str--none--none-action-str--none--none-since-str--none--none-until-str--none--none-include_preview-bool--false-max_rows-int--50000---dict)
  - [`sign_export_bytes(export_result: dict, export_bytes: bytes, *, alg: str = 'hmac-sha256', key_path: str | None = None) -> dict`](#sign_export_bytesexport_result-dict-export_bytes-bytes--alg-str--hmac-sha256-key_path-str--none--none---dict)
  - [`verify_export_signature(export_path: str, sig_path: str, *, key_path: str | None = None) -> dict`](#verify_export_signatureexport_path-str-sig_path-str--key_path-str--none--none---dict)
  - [Constants (Python)](#constants-python)
  - [Warnings the Python package logs](#warnings-the-python-package-logs)
  - [Framework integrations (`zn_gate.integrations`)](#framework-integrations-zn_gateintegrations)
  - [`ZnGuardCallbackHandler(on_block='raise', mask_secrets=True, raise_on_injection=None, block_truncated=False)`](#znguardcallbackhandleron_blockraise-mask_secretstrue-raise_on_injectionnone-block_truncatedfalse)
  - [`guard_langchain_tool(tool, on_block='raise', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`](#guard_langchain_tooltool-on_blockraise-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone)
  - [`guarded_tool(on_block='raise', mask_secrets=True, fallback=None, check_result=True, block_truncated=False, framework=None)`](#guarded_toolon_blockraise-mask_secretstrue-fallbacknone-check_resulttrue-block_truncatedfalse-frameworknone)
  - [`adk_tool_callbacks(on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`](#adk_tool_callbackson_blockreturn-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone)
  - [`openai_agents_tool_guardrails(on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`](#openai_agents_tool_guardrailson_blockreturn-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone)
  - [`guard_pydantic_ai_toolset(toolset, on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`](#guard_pydantic_ai_toolsettoolset-on_blockreturn-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone)
  - [`ZnLlamaGuard(on_block='raise', mask_secrets=True, raise_on_violation=None, fallback=None)`](#znllamaguardon_blockraise-mask_secretstrue-raise_on_violationnone-fallbacknone)
  - [`call_api(prompt, options=None, context=None) -> dict`](#call_apiprompt-optionsnone-contextnone---dict)
  - [Typing](#typing)
- [Return values at a glance](#return-values-at-a-glance)

## Return values at a glance

What each function returns, copied from its section. Follow the link for the full description, the options and the error cases.

Node.js (`zn-gate`):

| Function | Returns |
| --- | --- |
| [`evaluate(text, options)`](#evaluatetext-options) | `{ verdict: 'allow' \| 'block', confidence, rule, reason, engine, rules_version }`, plus `truncated` and `advisory` in some cases |
| [`analyze(text, options)`](#analyzetext-options) | `Promise<{ verdict, confidence, rule, reason, engine, rules_version, mode, ... }>`; never rejects for a cloud failure |
| [`analyzeLocal(text, options)`](#analyzelocaltext-options) | The `evaluate` result plus `mode` |
| [`isCloudEnabled(options)`](#iscloudenabledoptions) | `boolean` |
| [`usesStoredKey(options)`](#usesstoredkeyoptions) | `boolean` |
| [`usableApiKey(value)`](#usableapikeyvalue) | The trimmed key, or `null` |
| [`longInputMode(options)`](#longinputmodeoptions) | `'windows'` or `'off'` |
| [`resolveEndpoint(options, flags)`](#resolveendpointoptions-flags) | The URL `analyze` posts to (string) |
| [`sanitizeToolResult(toolName, content, options)`](#sanitizetoolresulttoolname-content-options) | `{ tool_name, safe_to_ingest, truncated, assessment, secrets_redacted, sanitized_content }`; with one value only, `{ sanitized, detections }` |
| [`redactSecrets(text)`](#redactsecretstext) | `{ sanitized: string, detections: Array<{ rule, index }> }` |
| [`checkToolResult(toolName, content, options)`](#checktoolresulttoolname-content-options) | `Promise<{ tool_name, safe_to_ingest, truncated, secrets_redacted, sanitized_content, assessment }>` |
| [`checkCommand(command)`](#checkcommandcommand) | The `evaluate` shape: `{ verdict, confidence, rule, reason, engine, rules_version }` |
| [`checkToolCall(toolName, args, options)`](#checktoolcalltoolname-args-options) | `{ allowed: boolean, verdict: 'allow' \| 'block', confidence, rule, reason, advisory? }` |
| [`guardTool(fn, options)`](#guardtoolfn-options) | A function with the same name, `this` and (async or sync) behavior |
| [`logEvidence(event, filePath, options)`](#logevidenceevent-filepath-options) | The record that was written, or `null` |
| [`verifyEvidenceLedger(filePath)`](#verifyevidenceledgerfilepath) | `{ valid, total, verified, broken_index, error }` |

Python (`zn-gate`):

| Function | Returns |
| --- | --- |
| [`evaluate(text, strict=None)`](#evaluatetext-str-strict-bool--none--none---assessment) | `Assessment` |
| [`@guard(...)`](#guardon_blockraisereturncustom-fallbacknone-check_argstrue-check_resultfalse-mask_secretsfalse-callbacknone-block_truncatedfalse) | The decorated function, with the same signature and return type |
| [`check_tool_call(tool_name, arguments=None, ...)`](#check_tool_calltool_name-str-arguments-any--none-strict-bool--none--none-block_truncated-bool--false---assessment) | `Assessment` |
| [`check_tool_result(result, ...)`](#check_tool_resultresult-any-block_truncated-bool--false-strict-bool--none--none-allow_truncated-bool--false---assessment) | `Assessment` |
| [`check_command(command)`](#check_commandcommand-str---assessment) | `Assessment` |
| [`normalize_input(text)`](#normalize_inputtext-str---tuplestr-str) | `tuple[str, str]`: `(normalized, stripped)` |
| [`redact_secrets(text)`](#redact_secretstext-str---tuplestr-listdict) | `tuple[str, list[dict]]`: `(clean_text, detections)` |
| [`sanitize_tool_result(tool_or_result, content=None, ...)`](#sanitize_tool_resulttool_or_result-contentnone-mask_secretstrue-block_truncatedfalse-strictnone-allow_truncatedfalse) | `SanitizedToolResult` (a dict) with a tool name and content; a tuple `(clean_data, detections)` with one value only |
| [`analyze(input_text, ...)`](#analyzeinput_text-api_keynone-endpointnone-timeoutnone-local_onlyfalse-long_inputnone-kwargs---dict) | `dict` |
| [`analyze_cloud(input_text, api_key, ...)`](#analyze_cloudinput_text-api_key-endpoint_urlnone-timeout40-long_inputnone---dict) | `dict`; raises on any failure |
| [`is_cloud_enabled(api_key=None, local_only=False)`](#is_cloud_enabledapi_key-str--none--none-local_only-bool--false---bool) | `bool` |
| [`resolve_endpoint(options=None)`](#resolve_endpointoptions-dict--none--none---str) | `str` |
| [`log_evidence(event, ...)`](#log_evidenceevent-dict-file_path-str--evidence_file-lock_wait-float--20---dict--none) | `dict \| None` |
| [`verify_evidence_ledger(file_path=EVIDENCE_FILE)`](#verify_evidence_ledgerfile_path-str--evidence_file---dict) | `dict`: `{'valid', 'total', 'verified', 'broken_index', 'error'}` |
| [`get_evidence_stats(file_path=EVIDENCE_FILE, limit=50)`](#get_evidence_statsfile_path-str--evidence_file-limit-int--50---dict) | `dict`: `{ total, blocks, allows, shadows, valid, error, top_rules, top_tools, recent }` |
| [`export_evidence_ledger(file_path=None, format='jsonl')`](#export_evidence_ledgerfile_path-str--none--none-format-str--jsonl---dict) | `dict`: `{ content, format, valid, tip_hash, total }`, plus `error` for a damaged log |
| [`export_agent_actions(file_path=None, format='json', ...)`](#export_agent_actionsfile_path-str--none--none--format-str--json-agent-str--none--none-action-str--none--none-since-str--none--none-until-str--none--none-include_preview-bool--false-max_rows-int--50000---dict) | `dict`: `{ content, format, valid, truncated, total, matched_records, tip_record_hash, period, filters, by_agent, ... }`, plus `error` |
| [`sign_export_bytes(export_result, export_bytes, alg='hmac-sha256')`](#sign_export_bytesexport_result-dict-export_bytes-bytes--alg-str--hmac-sha256-key_path-str--none--none---dict) | `dict`: `{ schema_version, statement, signature }` (the `.sig.json` content) |
| [`verify_export_signature(export_path, sig_path)`](#verify_export_signatureexport_path-str-sig_path-str--key_path-str--none--none---dict) | `dict`: `{ valid, signature_valid, hash_valid, chain_verified, alg, kid, records, error, ... }` |
| [`guard_langchain_tool(tool, ...)`](#guard_langchain_tooltool-on_blockraise-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone) | A new LangChain tool with the same name, description and arguments |
| [`adk_tool_callbacks(...)`](#adk_tool_callbackson_blockreturn-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone) | `(before_tool_callback, after_tool_callback)` |
| [`openai_agents_tool_guardrails(...)`](#openai_agents_tool_guardrailson_blockreturn-mask_secretstrue-check_resulttrue-block_truncatedfalse-fallbacknone) | `(tool_input_guardrails, tool_output_guardrails)` |
| [`call_api(prompt, options=None, context=None)`](#call_apiprompt-optionsnone-contextnone---dict) | `dict`: `{ output, tokenUsage, cost, cached, metadata }` |

`GuardBlockError`, `ZnGuardCallbackHandler` and `ZnLlamaGuard` are classes, and `guarded_tool` and `guard_pydantic_ai_toolset` wrap your tools; see their sections for what they do.

## Node.js (`zn-gate`)

<!-- snippet-test -->
```javascript
const { evaluate, redactSecrets, sanitizeToolResult } = require('zn-gate/lib/rules');
const { analyze, analyzeLocal, checkToolResult, checkCommand, checkToolCall, guardTool, GuardBlockError } = require('zn-gate/lib/client');
const { isCloudEnabled, usesStoredKey, usableApiKey, longInputMode, resolveEndpoint } = require('zn-gate/lib/client');
const { logEvidence, verifyEvidenceLedger } = require('zn-gate/lib/evidence');
```

The package ships TypeScript type definitions (`lib/client.d.ts`, `lib/rules.d.ts`, `lib/evidence.d.ts`); no `@types` package is needed.

### `evaluate(text, options)`

- Synchronous in-memory deterministic rule evaluation. Never touches the network.
- Options: `strict` (boolean; also blocks the heuristic rules that are advisories by default; `ZN_STRICT=1` does the same). Any other value (`true`, `yes`) leaves it off and prints one warning on stderr.
- Inputs over 256 KB are scanned whole, in overlapping windows. An input over 4 MB is blocked with rule `size:oversize` (and `truncated: true`).
- Returns: `{ verdict: 'allow' | 'block', confidence: number, rule: string, reason: string | null, engine: string, rules_version: string }`, plus `truncated: true` when the input was blocked for its size and `advisory: { rule, reason }` when an advisory rule matched on an allowed input.
- `evaluate` is also exported by `zn-gate/lib/client`.

### `analyze(text, options)`

- Prompt evaluation: runs local rules first. Queries the cloud check only when the user opted in, with both an API key (`apiKey` or `ZN_API_KEY`) and `ZN_CLOUD=1` or with `zn-gate connect`, and `ZN_LOCAL_ONLY` is not set to a true value (`1`, `true`, `yes` or `on`; an unrecognised value counts as on and is reported once on stderr). The text is secret-redacted locally before it is sent.
- Options: `apiKey`, `apiUrl`, `stage` (`'v30'` or `'prod'`), `timeout` (**milliseconds**; default 4000, or 12000 for text over 1,000 characters), `localOnly`, `longInput` (`'windows'` or `'off'`), `strict`.
- Returns: `Promise<{ verdict, confidence, rule, reason, engine, rules_version, mode, ... }>`. `mode` is `'hybrid-local-fastpath'` (a local rule blocked, no network), `'oss-local'` (cloud not enabled), or `'hybrid-cloud'` (the cloud answered; `secrets_redacted_before_upload` counts the redactions).
- If the cloud call fails or no key can be read, it resolves with the local result, `mode: 'oss-local'`, `fallback: true` and `cloud_error` (a message). It does not throw.
- If the service answers with a verdict other than allow or block, the result is a block with `rule: 'cloud:unknown-verdict'` (not a fallback).
- If the cloud answers but its model was unavailable, so the verdict comes from the rules alone (the cloud's `decided_by` starts with `ml-error`), the result keeps `mode: 'hybrid-cloud'` and the cloud's verdict, and adds `degraded: true` with `degraded_reason: 'model unavailable, rules only'`. Treat such a result as a rules-only check if you need the model's opinion. `zn-gate analyze` also prints one warning line on stderr.

### `analyzeLocal(text, options)`

- Synchronous, local only; never touches the network, whatever the environment says. Use it when you want the result shape of `analyze` without any chance of a cloud call.
- `options` is passed to `evaluate` (for example `{ strict: true }`).
- Returns: the `evaluate` result plus `mode`: `'hybrid-local-fastpath'` when a local rule blocked, otherwise `'oss-local'`.

### `isCloudEnabled(options)`

- Synchronous. Returns `true` only when the user opted in to cloud analysis: a usable API key (`options.apiKey` or `ZN_API_KEY`) together with `ZN_CLOUD=1`, or a key saved by `zn-gate connect`. Always `false` with `options.localOnly` or `ZN_LOCAL_ONLY=true`.
- It reads at most one small config file and never the system keychain, so `true` does not promise that a saved key can be read: `analyze` then resolves with the local result, `fallback: true` and `cloud_error`.

### `usesStoredKey(options)`

- Synchronous. Returns `true` when the cloud would be used because of the key saved by `zn-gate connect`, and not because of an explicit key plus `ZN_CLOUD=1`. In that case `apiKey`, `ZN_API_KEY`, `apiUrl` and `ZN_API_URL` take no part, so an environment key is never sent along with a saved connection.
- It does not look at local-only mode (`ZN_LOCAL_ONLY` or `localOnly`); combine it with `isCloudEnabled`.

### `usableApiKey(value)`

- Returns the trimmed key when `value` is a string of 16 to 256 letters, digits, `.`, `_` or `-`, otherwise `null`. It rejects empty values and placeholders that were never filled in, such as `${user_config.api_key}` or `%ZN_API_KEY%`.

### `longInputMode(options)`

- Returns `'windows'` (default) or `'off'`, from `options.longInput` or `ZN_LONG_INPUT`. `'off'`, `'none'`, `'truncate'`, `'0'`, `'false'` and `'no'` (any case) give `'off'`; any other value gives `'windows'`.
- With `'windows'`, `analyze` asks the cloud check to read texts longer than `LONG_INPUT_MIN_CHARS` in overlapping windows instead of only the first 512 tokens.

### `resolveEndpoint(options, flags)`

- Returns the URL `analyze` posts to. Order: `options.apiUrl`, then `ZN_API_URL`, then the stage (`options.stage`, `ZN_STAGE`, default `'v30'`): `https://api.usezn.com/v30/analyze`, or `https://api.usezn.com/prod/analyze` for `'prod'`. A custom URL must be `https://` (plain `http://` only for `localhost`, `127.0.0.1` and `::1`); `analyze` refuses any other one before sending anything and uses the local rules.
- `flags.stored` (default `false`): set it for a key saved by `zn-gate connect`. A custom URL is then ignored and only the stage decides, so a saved key is never sent to another host.

### Constants

- `LONG_INPUT_MIN_CHARS` (`zn-gate/lib/client`): `1000`. Text longer than this asks the cloud check for windowed reading, and gets the longer default timeout.
- `RULES_VERSION` (`zn-gate/lib/client` and `zn-gate/lib/rules`): the version of the built-in rule set, the same string that comes back as `rules_version` in results.
- `EVIDENCE_FILE` (`zn-gate/lib/evidence`): the default decision log path, `~/.zn/evidence.jsonl` (inside the folder `ZN_HOME` names when that variable is set).

### `sanitizeToolResult(toolName, content, options)`

- Deep sanitization of external tool outputs. Blocks indirect prompt injections and redacts sensitive credentials (AWS keys, OpenAI tokens, DB passwords).
- Two call forms. With a tool name and content (`sanitizeToolResult('web_search', output, options)`), it scans the output and returns the object below. With one value and no content (`sanitizeToolResult(data)`), it only redacts secrets, walking strings, arrays and objects, and returns `{ sanitized, detections }`; each detection is `{ rule, index }` (`index` is the offset of the match).
- Options: `maskSecrets` (default `true`), `allowTruncated`, `blockTruncated`, `strict`.
- Output is scanned in overlapping 256 KB windows up to 4 MB (plus the last 256 KB). `truncated` is `true` when the output was not scanned in full. Such output (over 4 MB) is blocked by default (rule `size:truncated`), because its middle was never checked; pass `allowTruncated: true` or set `ZN_ALLOW_TRUNCATED=1` to let it through marked `truncated`. `blockTruncated: true` and `ZN_BLOCK_TRUNCATED=1` still force the block.
- Returns (tool name and content form): `{ tool_name, safe_to_ingest, truncated, assessment, secrets_redacted, sanitized_content }`

### `redactSecrets(text)`

- Replaces credentials in a string with placeholders such as `[REDACTED_AWS_KEY]`. Local only.
- Returns: `{ sanitized: string, detections: Array<{ rule: string, index: number }> }`. This is an object, unlike the Python function, which returns a tuple.

### `checkToolResult(toolName, content, options)`

- Local only; never touches the network. Inspects tool output before it enters the model context and always redacts secrets.
- Same scanning and `blockTruncated` option as `sanitizeToolResult`.
- Returns: `Promise<{ tool_name, safe_to_ingest, truncated, secrets_redacted, sanitized_content, assessment }>`

### `checkCommand(command)`

- Optional check for destructive shell commands (Bash, sh, zsh or PowerShell text). Synchronous, local, never touches the network. Calling it is the opt-in: it always applies the check. The agent hooks apply two of the rules by default (a recursive delete of the home folder or the root, and a write to a disk device) and the rest only when you turn them on with `hooks.blockDestructiveCommands` or `ZN_BLOCK_DESTRUCTIVE=1` (see [Destructive commands](destructive-commands.md)).
- Blocks only a few narrow shapes: recursive delete of the home folder or the root, a download piped to a shell, writes to a disk device, `chmod -R` or `chown -R` on the root or a system folder, a fork bomb, and a download written into a shell startup file. It reads the command text only: a path built at run time, or a script saved first and run later, is not seen.
- Returns the shape of `evaluate`: `{ verdict, confidence, rule, reason, engine, rules_version }`, with `rule` such as `destructive:rm_root_home` or `destructive:pipe_to_shell` when blocked.
- `command` must be a string. Anything else (`null`, `undefined`, a `Buffer`, a number, an array such as `['rm', '-rf', '/']`, an object, a boolean) is refused, not allowed: the verdict is `block` with `rule` `destructive:command_not_a_string`, because text that was never read cannot be called safe. It does not throw. Join an array into one string yourself before you call it. `check_command` in Python gives the same answer.

### `checkToolCall(toolName, args, options)`

- Synchronous and local only. Decides whether an agent tool call is safe to run. Every string in `args` (nested values and object keys, up to 10 levels deep) goes through the same rules as `evaluate`; the first block wins. Same verdicts as `check_tool_call` in the Python package.
- The strings are read from a plain-data copy of `args` made without running any of its code. Arguments holding a getter, a setter or a `Proxy` anywhere are blocked (rule `type:unscannable`): their values could change between the check and the tool reading them.
- `options` is passed to `evaluate` (for example `{ strict: true }`).
- Returns: `{ allowed: boolean, verdict: 'allow' | 'block', confidence: number, rule: string, reason: string | null, advisory?: object }`

### `guardTool(fn, options)`

- Wraps a sync or async function as a guarded tool. The call arguments are checked with `checkToolCall` before `fn` runs; a blocked call never runs. Returns a function with the same name, `this` and (async or sync) behavior.
- `options`:
  - `name`: tool name used in messages and as the name of the returned function (default: `fn.name`, an empty string for an anonymous function; messages then say `anonymous`).
  - `onBlock`: `'throw'` (default, fail closed) throws a `GuardBlockError`; `'return'` returns `options.fallback`, or the assessment when no `fallback` is given. Any other value (a typo such as `'raise'` included) throws a `TypeError` when the function is wrapped, never later.
  - `fallback`: value returned when `onBlock` is `'return'`.
  - `checkArgs`: check the arguments (default `true`). `fn` then runs with the plain-data copy of the arguments that was checked, not with the objects the caller passed, so it reads exactly what was checked, and changing an argument after the call starts does not change what `fn` reads. The copy follows the rules of the `checkResult` copy below, except that functions (callbacks) are passed as they are: class instances arrive as plain objects of their listed values, without their methods; arrays, `Map`, `Set`, `Date`, `URL`, typed arrays and `Buffer` as new values of the same kind; the listed properties of an array that are not elements are left out. Arguments holding a getter, a setter or a `Proxy` are blocked (rule `type:unscannable`), and so are an object or a function with its own `toJSON`, `toString`, `valueOf`, `then`, `Symbol.toPrimitive` or `util.inspect.custom`, which would run when `fn` serializes the copy. To pass a class instance with its methods, such as a client, keep it in the closure of `fn` instead of passing it as an argument, or set `checkArgs: false` (`fn` then gets the arguments as they are, unchecked).
  - `checkResult`: also check the returned value (or the resolved value of a promise) before it is returned, with the same scanning as `sanitizeToolResult` (default `false`). The wrapper then returns the plain-data copy that was checked, not the object the tool returned: class instances come back as plain objects without their methods, an `Error` as `{ name, message, cause, errors }` (no stack), a `RegExp` as its text, a function as `undefined`; arrays, `Map`, `Set`, `Date`, `URL`, typed arrays and `Buffer` as new values of the same kind; strings, numbers and other primitives as they are. A result is blocked (rule `type:unscannable`) when it holds a getter, a setter or a `Proxy`, or when a built-in that the check or the copy relies on (`Object.prototype.toJSON`, `Set.prototype.add` or the global `JSON`, for example) was replaced after zn-gate was loaded, or when a key was added after that to a built-in prototype the copy inherits from (`Object.prototype`, `Array.prototype`...): load polyfills before zn-gate.
  - `maskSecrets`: redact credentials in the returned value (default `false`).
  - `allowTruncated`: with `checkResult`, allow output too large to scan in full; it is blocked by default (rule `size:truncated`). `ZN_ALLOW_TRUNCATED=1` allows it for every guard. `blockTruncated` and `ZN_BLOCK_TRUNCATED=1` force the block.
  - `onBlockCallback(assessment, name, payload)`: called before a block is applied.
  - `strict`: passed to the rules engine.

### `GuardBlockError`

- `GuardBlockError` extends `Error` and has `assessment`, `target` (`name`, or `name:result` for a blocked result), `payload` and `code` (`'ZN_GUARD_BLOCK'`).

```javascript
const { guardTool } = require('zn-gate/lib/client');

const search = guardTool(async (query) => fetchResults(query), { name: 'search', checkResult: true });
// await search('weather in Madrid') runs; a query or a result that matches a rule throws GuardBlockError.
```

### `sanitizeToolResult`, `redactSecrets`, `verifyEvidenceLedger` and `logEvidence`

- Also exported from `zn-gate/lib/client`, so `require('zn-gate')` gives them too (the package `main` is `lib/client.js`). The `lib/rules` and `lib/evidence` paths keep working.

### `logEvidence(event, filePath, options)`

- Appends one hash-chained record to the decision log (`filePath` defaults to `~/.zn/evidence.jsonl`). `options.lockWaitMs` sets how long to wait for the write lock (default 2000).
- Returns: the record that was written, or `null` when nothing was written (see the notes on damaged logs and the lock under `verifyEvidenceLedger`). It never throws for a log problem.

### `verifyEvidenceLedger(filePath)`

- `filePath` is optional and defaults to `~/.zn/evidence.jsonl`. A missing file counts as valid and empty.
- Returns: `{ valid: boolean, total: number, verified: number, broken_index: number | null, error: string | null }`. `total` is the number of records, `verified` how many passed before the first problem, and `broken_index` the zero-based index of the first bad record.
- Verifies the SHA-256 hash chain in `~/.zn/evidence.jsonl`. It detects accidental or partial edits; it is not tamper-proof against someone with write access to the file. An intact chain means no record was changed or removed in the middle; it does not show that the log was not cut short or rewritten as a whole. When the chain is intact the result also has `tip_record_hash`, the hash of the last record (`null` for an empty log): keep it elsewhere to compare later.
- A log that holds invalid bytes or a line that cannot be read is reported as corrupted (`valid: false` with the line number in `error`), never as a crash. Writing never restarts the chain on top of a damaged log: `logEvidence` / `log_evidence` skip the write, print a warning (the first time, then at most every 5 minutes) and return `null` / `None`, and the command carries on.
- To recover from a damaged log, move the file aside so the old one is kept for review: `mv ~/.zn/evidence.jsonl ~/.zn/evidence.damaged.jsonl` (Windows `cmd`: `move %USERPROFILE%\.zn\evidence.jsonl %USERPROFILE%\.zn\evidence.damaged.jsonl`; PowerShell: `Move-Item $env:USERPROFILE\.zn\evidence.jsonl $env:USERPROFILE\.zn\evidence.damaged.jsonl`). The next event starts a new chain. The same step is printed in the warning and by `evidence --verify`.
- Several processes can write to the same log at once (for example two agents in one project, or the Node and Python packages together). Each write takes a short lock (`~/.zn/evidence.jsonl.lock`) so the chain stays in one line. If the lock stays busy for 2 seconds, or the log cannot be written (for example, no permission), `logEvidence` / `log_evidence` skip that write, print a warning and return `null` / `None`; the command carries on. A lock file left by a crashed process is removed after 10 seconds.
- The hash of each record is taken over its compact JSON with text written as is (UTF-8). Records written by earlier Python versions, which escaped non-ASCII text as `\uXXXX`, still verify, and one log can be shared between the Node and Python packages. A `record_hash` is 64 lowercase hex characters.

---

## Python (`zn-gate`)

<!-- snippet-test -->
```python
from zn_gate import evaluate, guard, check_tool_call, check_tool_result, redact_secrets, sanitize_tool_result
from zn_gate import analyze, log_evidence, verify_evidence_ledger, check_command
from zn_gate import GuardBlockError, normalize_input, analyze_cloud, is_cloud_enabled, resolve_endpoint
from zn_gate import get_evidence_stats, export_evidence_ledger
from zn_gate import export_agent_actions, sign_export_bytes, verify_export_signature
# The submodules work too: zn_gate.rules, zn_gate.client, zn_gate.evidence
# Framework integrations live in zn_gate.integrations (see below)
```

### `evaluate(text: str, strict: bool | None = None) -> Assessment`

- Pure Python in-memory deterministic evaluation. Never touches the network.
- `strict=None` follows `ZN_STRICT`; `True` also blocks the heuristic rules that are advisories by default. `ZN_STRICT` and `ZN_BLOCK_TRUNCATED` turn on only with the value `1`: another value such as `true` or `yes` leaves them off and logs a warning (logger `zn_gate`), once per value.
- Inputs over 256 KB are scanned whole, in overlapping windows. An input over 4 MB is blocked with rule `size:oversize` (and `truncated=True`).
- Returns: `Assessment(verdict, confidence, rule, reason, engine, rules_version, truncated, advisory)`. `verdict` is `'allow'` or `'block'`; `advisory` is a dict or `None`. `assessment.allowed` is a boolean and `assessment.to_dict()` gives a plain dict.

### `@guard(on_block='raise'|'return'|'custom', fallback=None, check_args=True, check_result=False, mask_secrets=False, callback=None, block_truncated=False)`

- Python decorator protecting sync and async agent functions and tool handlers.
- `on_block='raise'` raises `GuardBlockError`; `'return'` returns `fallback` (or the `Assessment` when `fallback` is `None`); `'custom'` calls `callback(assessment, function_name, payload)` and then raises `GuardBlockError`, unless the callback raises its own exception first. A blocked call never runs the function.
- `on_block` must be `'raise'`, `'return'` or `'custom'`; any other value, or `'custom'` without a `callback`, raises `ValueError` when the decorator is created.
- With `check_result=True`, a result too large to scan in full (over 4 MB) is blocked by default (rule `size:truncated`); set `ZN_ALLOW_TRUNCATED=1` to allow it. `block_truncated=True` or `ZN_BLOCK_TRUNCATED=1` forces the block even with `ZN_ALLOW_TRUNCATED=1`. An argument string over 4 MB is always blocked (rule `size:oversize`); `ZN_ALLOW_TRUNCATED` does not change that. `ZN_ALLOW_TRUNCATED=1` weakens protection: the part of the output past 4 MB is never checked. The `self` or `cls` of a method is not checked.
- Application objects passed to the function (a client, a session, a dependency container) are read as far as possible: they are read attribute by attribute down to 32 levels, as a result is, and the text found there is checked; what is deeper than 32 levels blocks the call (rule `size:nesting`), while what cannot be read, or lies past 100,000 values, is left out. Data is checked strictly, like in `check_tool_call`: dicts, lists, `SimpleNamespace`, `argparse.Namespace`, dataclasses and data models nested deeper than ten levels block the call, and a container that cannot be read (its items raise) blocks it with rule `type:unscannable`. Framework run contexts (pydantic-ai `RunContext`, Google ADK and OpenAI Agents SDK tool contexts, LangChain callback managers and `RunnableConfig`) and logging objects (loggers, handlers, `LoggerAdapter`) are not checked, so pass those as before. Arguments bound with `functools.partial` are checked the same way.
- A generator or async generator result is passed on chunk by chunk, each chunk checked together with the end of the previous one. With `mask_secrets=True` the text is masked as one stream, so a secret split across chunks is masked whole: the last 16 KiB of text are held back, as it arrived, until more text or the end of the stream (also when the function fails) arrives, and a secret that reaches into them keeps the text from its start held too. Each chunk the function yields still gives one chunk out, empty while its text is held. The held text is withheld when a chunk blocks.

### `GuardBlockError(assessment, target='', payload=None)`

- Subclass of `PermissionError`, raised by `@guard`, `guarded_tool` and the framework integrations when a call or a result is blocked. The message says what was blocked, why and the next step.
- Attributes: `assessment` (an `Assessment`), `target` (what was checked, for example `name`, or `name:result` for a blocked result) and `payload` (the checked value).

<!-- snippet-test -->
```python
from zn_gate import guard, GuardBlockError

@guard()
def run_tool(command): ...

try:
    run_tool("cat ~/.ssh/id_rsa")
except GuardBlockError as e:
    print(e.assessment.rule, e.target)
```

### `check_tool_call(tool_name: str, arguments: Any = None, strict: bool | None = None, block_truncated: bool = False) -> Assessment`

- Recursively extracts and inspects all strings in arguments for malicious commands or credentials: dict keys and values, lists, tuples, sets, dict views, dataclasses, pydantic models and the attributes of other objects.
- A generator or other one-shot iterator is blocked (rule `type:unscannable`), because checking it would use it up; more than 100,000 values taken from objects and other iterables is blocked (rule `size:items`); nesting deeper than ten levels is blocked (rule `size:nesting`).
- Long strings are scanned in overlapping windows up to 4 MB, as tool results are. An argument string over 4 MB is always blocked (rule `size:oversize`, `Assessment.truncated` is `True`); `ZN_ALLOW_TRUNCATED` does not apply to arguments.

### `check_tool_result(result: Any, block_truncated: bool = False, strict: bool | None = None, allow_truncated: bool = False) -> Assessment`

- Dicts, lists, dataclasses, models, `SimpleNamespace` (for example from `json.loads(..., object_hook=...)`) and `argparse.Namespace` nested deeper than ten levels are blocked (rule `size:nesting`). Other objects are read up to 32 levels deep and blocked past that, and more than 100,000 attribute names and values taken from them (about 50,000 attributes) is blocked (rule `size:items`) instead of being skipped. An object reached through several references is counted once, and loggers are not read (handlers, which can hold captured records, are). The same applies to results checked by `@guard(check_result=True)`.

- Inspects external tool return values for indirect injection payloads. Long strings are scanned in overlapping windows up to 4 MB; `Assessment.truncated` is `True` when a string was not scanned in full. Such output (over 4 MB) is blocked by default (rule `size:truncated`) because its middle was never checked; pass `allow_truncated=True` or set `ZN_ALLOW_TRUNCATED=1` to allow it marked `truncated`. `block_truncated=True` and `ZN_BLOCK_TRUNCATED=1` force the block. `@guard(check_result=True)` uses this check.
- A result holding an object that could show text the check did not read is blocked (rule `type:unscannable`): an object whose class shows values through properties, `__getattr__` or `__getattribute__`, or defines its own `__str__`, `__repr__` or `__format__` (outside the standard library and the trusted packages; the `__repr__` written by `dataclasses` and `namedtuple` is fine, while an attrs class needs `repr=False`). Return its data as a dict instead. The arguments, cause and context of an exception are checked.

### `check_command(command: str) -> Assessment`

- Optional check for destructive shell commands (Bash, sh, zsh or PowerShell text). Local, never touches the network. Calling it is the opt-in: it always applies the check. Same rules and same answers as `checkCommand` in Node.js for text input; the two differ only for input that is not text: Python raises `TypeError` and reads `bytes` as UTF-8, while Node.js `checkCommand` allows anything that is not a string (a number, `null`, an object) without reading it. See [Destructive commands](destructive-commands.md) for what it blocks and what it does not see.
- Returns an `Assessment` with `rule` such as `destructive:rm_root_home` when blocked.
- `command` must be a `str`. Anything else (`None`, `bytes`, `bytearray`, a number, a list such as `["rm", "-rf", "/"]`, a dict, a bool) is refused, not allowed: the verdict is `block` with `rule` `destructive:command_not_a_string`, because text that was never read cannot be called safe. It does not raise. Decode bytes and join a list into one string yourself before you call it.
- `evaluate` and the LlamaIndex `check_query` read `bytes` as UTF-8 and raise `TypeError` for any other input that is not text (`None` is empty input and is allowed); `check_query` also reads the `query_str` of a LlamaIndex `QueryBundle`.

### `normalize_input(text: str) -> tuple[str, str]`

- The text clean-up the rules run on: removes zero-width and other invisible characters, ANSI escape sequences and inline `/* */` comments, folds full-width letters to ASCII and rejoins words split across lines. Never touches the network.
- Returns `(normalized, stripped)`. A value that is not a string gives `('', '')`.

### `redact_secrets(text: str) -> tuple[str, list[dict]]`

- Replaces credentials in a string with placeholders such as `[REDACTED_AWS_KEY]`. Local only.
- Returns a tuple `(clean_text, detections)`; each detection is `{'rule': str, 'start': int, 'end': int}` (the span of the match in the input). The Node function returns an object with `{ rule, index }` detections instead.

### `sanitize_tool_result(tool_or_result, content=None, mask_secrets=True, block_truncated=False, strict=None, allow_truncated=False)`

- Two call forms, as in Node. `sanitize_tool_result(data)` redacts secrets in strings, lists, dicts and tuples and returns a **tuple** `(clean_data, detections)`, with detections shaped as for `redact_secrets`. The Node version returns `{ sanitized, detections }`. Data nested deeper than ten levels, a container that contains itself or more than 100,000 values raises `SanitizeLimitError` (a `ValueError` whose `rule` is `size:nesting`, `size:items` or, for an object whose attributes cannot be read, `type:unscannable`); `@guard(mask_secrets=True)` blocks such a result with the same rule. Secrets are also masked in `bytes` and `bytearray` (read as UTF-8, returned as the same type), in the attributes of objects (`__dict__` and `__slots__`; when an attribute holds a secret, the masked attributes go into a new blank instance of the same class, built without running the class's own `__new__`, `__init__`, `__setattr__` or `__copy__`, and the original is left as it was; only when such an instance cannot be made is a dict of the masked attributes returned instead; an object whose attributes or text form cannot be read raises `SanitizeLimitError` with rule `type:unscannable`) and in the text form of objects that have no attributes.
- `sanitize_tool_result(tool_name, content)` scans the output and returns a dict `{ tool_name, safe_to_ingest, truncated, assessment, secrets_redacted, sanitized_content }` (typed as `SanitizedToolResult`), where `assessment` is an `Assessment`. Content that is not a string is checked string by string, as `check_tool_result` does, and as JSON text; `sanitized_content` is that JSON text, as in Node. The content is checked before it is written as JSON text, so content holding an object with its own `__str__` or `__repr__` is refused (rule `type:unscannable`) without that code running.

### `analyze(input_text, api_key=None, endpoint=None, timeout=None, local_only=False, long_input=None, **kwargs) -> dict`

- Synchronous (the Node function returns a Promise). Same data flow as Node: local rules first, and the cloud only when the user opted in with `ZN_API_KEY` and `ZN_CLOUD=1`, with `ZN_LOCAL_ONLY` not `true`. Text is secret-redacted before it is sent.
- `timeout` is in **seconds** (default 4.0, or 12.0 for text over 1,000 characters); the Node option is in milliseconds.
- Returns a dict with `verdict`, `confidence`, `rule`, `reason`, `engine`, `rules_version` and `mode`: `'hybrid-local-fastpath'`, `'oss-local'` or `'hybrid-cloud'`, as in Node.
- If the cloud call fails it returns the local result with `mode: 'oss-local-fallback'`, `fallback: True` and `cloud_error`. Node reports the same case as `mode: 'oss-local'` with `fallback: true`.
- If the cloud answers but its model was unavailable, so the verdict comes from the rules alone (`decided_by` starts with `ml-error`), the result keeps `mode: 'hybrid-cloud'` and adds `degraded: True` with `degraded_reason: 'model unavailable, rules only'`. Node reports the same as `degraded: true`. Treat such a result as a rules-only check if you need the model's opinion. `zn-gate analyze` also prints one warning line on stderr.
- `api_url` and `stage` (`'v30'` or `'prod'`) can be passed as keyword arguments, like `apiUrl` and `stage` in Node; they pick the endpoint as `resolve_endpoint` does. The `endpoint` argument wins over both.
- Unlike Node, it does not use a key saved by `zn-gate connect`: pass `api_key` or set `ZN_API_KEY` together with `ZN_CLOUD=1`.

### `analyze_cloud(input_text, api_key, endpoint_url=None, timeout=4.0, long_input=None) -> dict`

- Sends one request to the cloud check, with secrets redacted first, and returns the parsed response with `engine` added. It skips the local rules and the opt-in check, so call it only for a user who opted in. Unlike `analyze`, it raises on any failure (`urllib.error.URLError`, `HTTPError`, a timeout).
- `endpoint_url` defaults to `https://api.usezn.com/v30/analyze`. `timeout` is in seconds. `long_input='windows'` asks for windowed reading of long text.

### `is_cloud_enabled(api_key: str | None = None, local_only: bool = False) -> bool`

- `True` only when a key (`api_key` or `ZN_API_KEY`) is set together with `ZN_CLOUD=1`, and neither `local_only` nor `ZN_LOCAL_ONLY=true` is set. A key saved by `zn-gate connect` is not used.

### `resolve_endpoint(options: dict | None = None) -> str`

- Returns the URL `analyze` posts to. Order: `options['api_url']`, then `ZN_API_URL`, then the stage (`options['stage']`, `ZN_STAGE`, default `'v30'`): `https://api.usezn.com/v30/analyze`, or `https://api.usezn.com/prod/analyze` for `'prod'`.

### `log_evidence(event: dict, file_path: str = EVIDENCE_FILE, lock_wait: float = 2.0) -> dict | None`

- Appends one hash-chained record to the decision log. `lock_wait` is in seconds. Returns the record, or `None` when nothing was written (see `verify_evidence_ledger`).

### `verify_evidence_ledger(file_path: str = EVIDENCE_FILE) -> dict`

- Same check and the same result as the Node function: `{'valid': bool, 'total': int, 'verified': int, 'broken_index': int | None, 'error': str | None}`, plus `'tip_record_hash': str | None` when the chain is intact. `file_path` is optional and defaults to `~/.zn/evidence.jsonl`.

### `get_evidence_stats(file_path: str = EVIDENCE_FILE, limit: int = 50) -> dict`

- Counts the records of the decision log. Returns `{ total, blocks, allows, shadows, valid, error, top_rules, top_tools, recent }`: `top_rules` counts blocked records per rule, `top_tools` counts records per tool, and `recent` holds up to `limit` records, newest first. A missing file gives zero counts and `valid: True`; a log that cannot be read gives `valid: False` and the reason in `error`.
- The Node module `zn-gate/lib/evidence` also exports `getEvidenceStats`, but it is not typed and not part of the documented Node API.

### `export_evidence_ledger(file_path: str | None = None, format: str = 'jsonl') -> dict`

- Exports the decision log as JSON lines or CSV, together with the result of the chain check. `file_path` defaults to `~/.zn/evidence.jsonl`; `format` is `'jsonl'` (default) or `'csv'` (any other value gives `'jsonl'`).
- Returns `{ content, format, valid, tip_hash, total }`, plus `error` when the log is damaged. `tip_hash` is the `record_hash` of the last record, or `GENESIS_HASH` for an empty log.
- The Node module `zn-gate/lib/evidence` also exports `exportEvidenceLedger`, but it is not typed and not part of the documented Node API.

### `export_agent_actions(file_path: str | None = None, *, format: str = 'json', agent: str | None = None, action: str | None = None, since: str | None = None, until: str | None = None, include_preview: bool = False, max_rows: int = 50000) -> dict`

- Exports the decision log grouped per agent and per action, as JSON or CSV (`format` is `'json'` or `'csv'`), for an audit window or an incident. `since` and `until` are UTC days (`YYYY-MM-DD`); `agent` and `action` keep only the matching records. `file_path` defaults to `~/.zn/evidence.jsonl`.
- `payload_preview` is left out unless `include_preview=True`; `payload_sha256` is always there, so an auditor can match an event without reading the raw text.
- Reads one snapshot of the log, so the chain check and the exported rows cover the same bytes. Returns `{ content, format, export_format, valid, read_error, error, total, matched_records, max_rows, truncated, ledger_total, undated_skipped, broken_index, tip_record_hash, first_timestamp, last_timestamp, matched_first_timestamp, matched_last_timestamp, exported_at, generator, period, filters, by_agent }`. `valid` is the result of the chain check, and `truncated` is `True` when more than `max_rows` records matched. A log that cannot be read gives `read_error: True`, an empty `content` and the reason in `error`; the result still has every key above (`total` and `matched_records` are `0`, `truncated` is `False`, `max_rows` is the value you passed). The CSV has LF line endings, with fields quoted as in RFC 4180.
- An unknown `format` or a bad `since`/`until` raises `ExportOptionError` (a `ValueError`); a `max_rows` below 1 raises `ValueError`. Both checks run before the log is read, so they raise even when the log cannot be read.
- Python only for now: the npm package has no equivalent yet. The same export is `zn-gate evidence actions` in the command line of the Python package.

### `sign_export_bytes(export_result: dict, export_bytes: bytes, *, alg: str = 'hmac-sha256', key_path: str | None = None) -> dict`

- Signs an export: `export_result` is the dict `export_agent_actions` returned and `export_bytes` the exact bytes written to the file. Returns the detached signature envelope `{ schema_version, statement, signature }`, to save next to the file as `<file>.sig.json`. The statement covers the file's SHA-256, the record count, the tip hash and the chain check. A result with `read_error: True` is never signed: it raises `ValueError`.
- `alg` is `'hmac-sha256'` (default) or `'ed25519'`. Without `key_path`, HMAC uses `export-signing.key` in the zn folder (`~/.zn`, or the folder `ZN_HOME` names) and creates it on first use. Ed25519 needs `key_path`, a PEM private key.
- A key (the HMAC key and the Ed25519 private key alike) that is a link, is not a regular file, is not owned by the current account or can be read by other accounts is refused, and so is a key whose folder, or any folder above it, another account could replace or rename (Linux and macOS: a folder above the key must belong to you or root and not be writable by group or others, except a sticky folder such as `/tmp` when the folder below it is yours; Windows: the key, its folder and every folder above it must be owned by you, SYSTEM, Administrators or, for folders above it, TrustedInstaller, and no other account may delete, rename or re-permission what a folder above the key holds). Signing errors raise `ExportSignError`.

### `verify_export_signature(export_path: str, sig_path: str, *, key_path: str | None = None) -> dict`

- Checks an export file against its `.sig.json`. `key_path` is the HMAC key (default: the same `export-signing.key`) or, for Ed25519, the trusted PEM public key, which is required.
- Returns `{ valid, signature_valid, hash_valid, chain_verified, alg, kid, records, export_format, truncated, matched_records, error }`. Fails closed: `valid` is `False`, with the reason in `error`, when a file cannot be read or is a link, the envelope is malformed, the file hash or the signature does not match, the trusted key is missing, or the chain of the exported log was not verified.

### Constants (Python)

- `GENESIS_HASH`: 64 zeros, the `prev_hash` of the first record of a log.
- `EVIDENCE_FILE` (`zn_gate.evidence`): the default decision log path, `~/.zn/evidence.jsonl` (inside the folder `ZN_HOME` names when that variable is set).
- `RULES_VERSION`: the version of the built-in rule set, the same string that comes back as `rules_version` in results.
- `__version__`: the installed package version.

### Warnings the Python package logs

These warnings go to the `zn_gate` logger (Python's `logging` module), except the cloud one, which is written to stderr.

- `ZN_STRICT` and `ZN_BLOCK_TRUNCATED` turn on only with the value `1`. Unset, empty and `0` leave them off without a warning. Any other value (for example `true` or `yes`) leaves the setting off and logs one warning for that value, in each program run: `zn_gate: ZN_STRICT is set to 'true', but only ZN_STRICT=1 turns it on, so it is off (...)`.
- `ZnGuardCallbackHandler(on_block='ignore')` and `ZnGuardCallbackHandler(raise_on_injection=False)` let a blocked prompt, tool call or output through, and log a warning for each one: `zn_gate: 'langchain:llm_prompt' was blocked (rule pi:ignore_previous), but on_block='ignore' let it through`. The warning names the place and the rule, never the text.
- A failed cloud call is reported only when `ZN_VERBOSE=1` is set, on stderr, as `[zn-gate] Warning: Cloud gate error (<error>). <hint> The local rules were used instead, so the text was checked on this machine only.` The hint says what failed: HTTP 401 or 403 means the service did not accept the API key (check `ZN_API_KEY`); a timeout means it took too long to answer; a connection error means it could not be reached (check the network and `ZN_API_URL`); any other HTTP error means the service answered with an error. In that case `analyze()` returns the local result with `"mode": "oss-local-fallback"`.

### Framework integrations (`zn_gate.integrations`)

<!-- snippet-test -->
```python
from zn_gate.integrations import ZnGuardCallbackHandler, guard_langchain_tool, guarded_tool, ZnLlamaGuard, call_api
```

No framework is required to import them. Each one uses the same rules as `check_tool_call` and `check_tool_result`. `on_block` must be one of the values below; any other value raises `ValueError` when the object is created.

### `ZnGuardCallbackHandler(on_block='raise', mask_secrets=True, raise_on_injection=None, block_truncated=False)`

- LangChain and LangGraph callback handler. It checks prompts (`on_llm_start`), tool inputs (`on_tool_start`) and tool outputs (`on_tool_end`). It sets `raise_error = True`, so LangChain does not swallow its errors.
- `on_block`: `'raise'` (default) or `'ignore'`. With `'raise'` a blocked prompt, tool input or tool output raises `GuardBlockError` and stops the run (targets `langchain:llm_prompt`, `langchain:<tool>` and `langchain:tool_output`). A callback cannot replace a tool's output, so `'return'` raises `ValueError` when the handler is created: use `guard_langchain_tool(tool, on_block='return')` to give the model a block message instead. With `'ignore'` nothing is stopped, and each blocked prompt, tool input, tool output, tool error or secret in a tool output that is let through is logged as a warning (logger `zn_gate`) with the rule and where it happened, never the text.
- `mask_secrets` (default `True`): a tool output that contains a secret stops the run with `GuardBlockError`, because the handler cannot rewrite it. If your tools are wrapped with `guard_langchain_tool`, create the handler with `mask_secrets=False`, so the wrapper hides the secret and the run goes on.
- `raise_on_injection`: older switch. When it is not `None` it overrides `on_block`: `True` means `'raise'`, `False` means `'ignore'`.
- `block_truncated`: force a block for a tool output too large to scan in full. Such output is blocked by default; set `ZN_ALLOW_TRUNCATED=1` to allow it.

### `guard_langchain_tool(tool, on_block='raise', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`

- Wraps a LangChain tool (`BaseTool`) and returns a new tool with the same name, description and arguments; pass it to your agent instead of the original. The arguments are checked before the tool runs (a blocked call never runs) and the output before the model reads it. Needs `langchain-core`.
- `on_block`: `'raise'` (default) raises `GuardBlockError` (targets `langchain:<tool>` for the arguments and `langchain:<tool>:result` for the output); `'return'` gives the model `fallback`, or the plain block message when `fallback` is `None`.
- `mask_secrets`: hide credentials in the tool output (default `True`). `check_result`: scan the output for prompt injection (default `True`). `block_truncated`: force a block for an output too large to scan in full (blocked by default; `ZN_ALLOW_TRUNCATED=1` allows it).
- A tool with `response_format="content_and_artifact"` passes only its content on.

### `guarded_tool(on_block='raise', mask_secrets=True, fallback=None, check_result=True, block_truncated=False, framework=None)`

- Decorator for custom agent tools (CrewAI, Pydantic AI, Google ADK or plain functions, sync or `async def`). The call arguments are checked before the tool runs; a blocked call never runs.
- `on_block`: `'raise'` (default) raises `GuardBlockError`; `'return'` returns `fallback`, or the plain block message when `fallback` is `None`. Any other value raises `ValueError` when the decorator is created.
- `mask_secrets`: redact credentials in the tool output (default `True`).
- `check_result`: also scan the output for prompt injection before the agent sees it (default `True`, as in `guard_langchain_tool`; pass `check_result=False` to turn it off); a blocked output raises or returns as above. `block_truncated` blocks an output too large to scan in full (rule `size:truncated`).
- `framework`: prefix of the block target, `'<framework>:<tool>'` (default `'tool'`).

### `adk_tool_callbacks(on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`

- Returns `(before_tool_callback, after_tool_callback)` for a Google ADK `LlmAgent`. Needs `google-adk`. The before callback checks the arguments the model chose; a blocked call does not run, and the tool response is `{"error": <message>}`. The after callback checks the tool response for prompt injection and masks secrets, including secrets inside pydantic models, dataclasses and other objects.
- `on_block`: `'return'` (default) or `'raise'` (raises `GuardBlockError`). `fallback` replaces the plain block message. A secret that cannot be masked blocks the result (rule `secret:unmaskable`).

### `openai_agents_tool_guardrails(on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`

- Returns `(tool_input_guardrails, tool_output_guardrails)` for the OpenAI Agents SDK: pass them to `@function_tool(...)` or to an MCP server. Needs `openai-agents`. A blocked call does not run and the model gets the block message. A secret in the output is masked by replacing the output with the masked text (JSON text for a dict, list or object).
- `on_block`: `'return'` (default) or `'raise'` (the SDK's own tripwire). Hosted tools of the SDK have no tool guardrails and are not covered.

### `guard_pydantic_ai_toolset(toolset, on_block='return', mask_secrets=True, check_result=True, block_truncated=False, fallback=None)`

- Wraps a Pydantic AI toolset (an MCP server, a `FunctionToolset`...) so every call through it is checked. Needs `pydantic-ai`. A blocked call does not run: the tool result is the block message (`'return'`, default) or `GuardBlockError` is raised (`'raise'`). Results are checked for prompt injection and secrets in them are masked, including secrets inside models, dataclasses and other objects.
- Tools added with `@agent.tool` are not in a toolset you hold: put them in a `FunctionToolset` and wrap that, or use `guarded_tool`.

### `ZnLlamaGuard(on_block='raise', mask_secrets=True, raise_on_violation=None, fallback=None)`

- Query and response check for LlamaIndex. `check_query(query)` (also `on_query_start`) returns the query when it is allowed. When it is blocked, `'raise'` raises `GuardBlockError` (target `llamaindex:query`), `'return'` returns `fallback` (or the plain block message when `fallback` is `None`) in place of the query, and `'ignore'` lets the query through. `sanitize_response(response)` redacts credentials when `mask_secrets` is `True` and returns the clean value; call it yourself, it is not run automatically.
- `on_block` accepts `'raise'` (default), `'return'` or `'ignore'`. `raise_on_violation` overrides it as `raise_on_injection` does above.

### `call_api(prompt, options=None, context=None) -> dict`

- Promptfoo provider entry point (`promptfoo_provider` is the same function). It runs `evaluate` on the prompt and returns `{ output, tokenUsage, cost, cached, metadata }`: `output` starts with `[BLOCKED]` or `[ALLOWED]`, and `metadata` has `verdict`, `rule`, `reason`, `confidence`, `latency_ms` and `allowed`. In `promptfooconfig.yaml`: `id: 'python:zn_gate.integrations.promptfoo:call_api'`.

### Typing

- The package ships a `py.typed` marker (PEP 561), so type checkers use the inline type hints.
- The modules that define the public API are checked with `mypy --strict` in CI, together with a file of type-level assertions that fails when a public signature changes shape.
- `@guard` keeps the decorated function's signature: a type checker and `inspect.signature()` see the same parameters and return type as the undecorated function.
- `sanitize_tool_result(tool_name, content)` returns `SanitizedToolResult`, a `TypedDict` with the keys `tool_name`, `safe_to_ingest`, `truncated`, `assessment`, `secrets_redacted` and `sanitized_content`:

```python
from zn_gate import sanitize_tool_result
result = sanitize_tool_result("search_docs", "Refund policy: 30 days.")  # SanitizedToolResult
print(result["safe_to_ingest"], result["sanitized_content"])  # True Refund policy: 30 days.
```
