### Fixed
- `zn-gate connect` and the docs say that the optional cloud check needs an account with a paid plan. When the account has no active one (HTTP 402: no plan, trial over or payment due), the warning says so instead of asking to try again later, in both packages. Everything local stays free, with no account.
