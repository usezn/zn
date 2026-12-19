### Security
- On Windows, the vault's owner-only check no longer builds the built-in Administrator (LA) and Guest (LG) accounts from your own account's domain prefix. It reads this machine's own SID from the system, as the Python package does, and does not trust LA or LG when it cannot. A domain account with RID 500 was accepted as the machine's Administrator owner before.
