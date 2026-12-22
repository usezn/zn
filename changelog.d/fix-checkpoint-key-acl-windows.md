### Security
- PyPI package: on Windows, the permission check for the checkpoint signing key now also looks at the key's owner and at the folder's inherited entries, and no longer takes its helper programs from the `SystemRoot` environment variable. An account that is the machine's built-in Administrator is recognised as the current user instead of being refused. The machine's built-in Administrator and Guest accounts are identified by asking Windows, so a domain account that only shares their account number is never taken for them; if Windows cannot answer, they are treated as other accounts.

### Fixed
- On Windows, a checkpoint lock file is now removed after the command ends, so a second `evidence keygen` or key rotation right after the first no longer fails with "Could not acquire checkpoint lock".
- On Windows, evidence checkpoints signed with OpenSSL now verify: the signed message, keys and signatures are written and read byte for byte, without line-ending conversion.
