### Fixed
- `zn-gate reach` no longer lists `~/.npmrc` as a credential file when it only holds settings such as `prefix=` or `registry=`. It is listed only when it has an auth token, `_auth` or `_password` line. A password inside a connection URL in `.env`, such as `DATABASE_URL`, is counted as a secret, and a URL without a password is not.
