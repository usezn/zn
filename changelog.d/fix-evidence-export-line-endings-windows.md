### Fixed
- On Windows, the Python evidence log was written with CRLF line endings, so its exports differed from the ones made on Linux and macOS and from the npm package. The log is now written with LF only on every system, and an export keeps the line endings of the log it reads.
