### Fixed
- `zn-gate evidence --verify` in the npm package no longer prints an `[ok]` header over a tamper result. A result that is not intact now goes to stderr under a `[!]` header, as in the Python package. The exit code is unchanged.
- When the evidence log or the files of `zn-gate check` cannot be written because of a file size limit, a full disk or missing permission, both packages now say why in the same plain words, name the folder or file, and give the next step. Before, the npm package printed a raw system error and the Python package a `FileNotFoundError`.
