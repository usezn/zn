### Fixed
- `zn analyze` and the `analyze_prompt` MCP tool now check text up to 4 MiB in full (it was 64 KiB), the same as the Node and Python packages. `zn analyze` gives a text over 4 MiB the `size:oversize` block verdict and exits with code 2. The MCP tool answers it with an error result, as before.
