### Added
- The largest line `zn start` reads on its input can now be set with `server.stdin_max_line_bytes` or `ZN_STDIN_MAX_LINE_BYTES`. The default stays 16 MiB. A line over the limit is refused with an error that names it.

### Fixed
- `zn start` checks a large allowed tool call much faster and with far less memory: the neural check now tokenizes only the start of the text that the model reads, instead of the whole call. The rules and the scrubber still read all of it.
