# Third-party notices

The `zn-gate` Python package (wheel and source distribution) declares no runtime dependencies: installing it pulls in no other package. The `zn-gate` code itself is under the MIT License (see `LICENSE`).

## Runtime dependencies

None. `dependencies` in `pyproject.toml` is empty. The `test-frameworks` extra (LangChain and LlamaIndex) is only for the package's own tests; it is not installed with `zn-gate` and nothing from it is included in the package.

When a runtime dependency is added, it is listed here in a table with these columns, together with its licence text where its licence requires one. A test compares this table with `pyproject.toml`.

## Vendored material

| Package | Version | License | Source |
|---|---|---|---|
| gitleaks (provider token formats) | 8.30.1 | MIT | https://github.com/gitleaks/gitleaks |

### gitleaks v8.30.1 (provider token formats)

Some provider token formats in `zn_gate/rules.py` (marked there) are taken from the default configuration of [gitleaks](https://github.com/gitleaks/gitleaks) v8.30.1 (`config/gitleaks.toml`) and rewritten for zn-gate. No gitleaks code is included.

```text
MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
