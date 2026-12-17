### Security
- On Windows, the permission check for the checkpoint signing key now also looks at the key's owner and at the folder's inherited entries, and no longer takes its helper programs from the `SystemRoot` environment variable. An account that is the machine's built-in Administrator is recognised as the current user instead of being refused.

### Fixed
- On Windows, a checkpoint lock file is now removed after the command ends, so a second `evidence keygen` or key rotation right after the first no longer fails with "Could not acquire checkpoint lock".
