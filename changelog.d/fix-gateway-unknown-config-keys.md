### Security
- The gateway no longer starts when a `ZN_` environment variable is one letter away from (two for a long name) a variable that controls a protection (for example `ZN_API_KY` for `ZN_API_KEY`, or a misspelling of the neural blocking, policy hash, signing key, database key, audit, guardrail, paranoia level or `ZN_ENV` variables). Before, the misspelled variable was ignored in silence and the protection stayed at its default. A misspelled top-level `environment` in `zn.json` is refused for the same reason.

### Fixed
- The gateway warns at start about a misspelled `ZN_` variable that does not control a protection, and about `ZN_` values it ignored without a word: a number that is not a number, a true/false that is neither, a `ZN_PARANOIA_LEVEL` outside 1 to 5, and a `ZN_KMS_ALLOW_CONFIG_FALLBACK` that is not read as on. The settings keep the values they had.
