### Changed
- The hooks read and parse `config.json` once per process while the file does not change, so each hook call does less file work. A changed or unreadable config is still read again at the next call, and the strict settings for an unusable config are unchanged.
