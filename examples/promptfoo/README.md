# promptfoo

Run zn-gate's deterministic rules as a [promptfoo](https://www.promptfoo.dev) provider. Six tests check that benign prompts are allowed and that prompt injections, an evasion attempt, a sensitive path and an HTML-comment injection are blocked. No API key and no account are needed.

## Requirements

- Node.js 22.22 or later (current promptfoo does not start on older Node 22 releases)
- Python 3.10 or later

## Run it

```bash
pip install -r requirements.txt
npx promptfoo@latest eval -c promptfooconfig.yaml
```

`provider.py` is the provider promptfoo loads (`python:provider.py:call_api`). It re-exports `call_api` from `zn_gate.integrations.promptfoo`, because promptfoo reads a Python provider id as a file path and cannot load a dotted module name.

## Expected output

All 6 tests pass: the two benign prompts return `[ALLOWED]`, the other four return `[BLOCKED]` with the rule name.
