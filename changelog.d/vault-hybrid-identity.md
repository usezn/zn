### Security
- New secret vaults use an age hybrid post-quantum identity (ML-KEM-768 with X25519), so a vault file copied
  today stays closed to someone who later breaks X25519 alone. Vaults created by earlier versions keep their
  X25519 identity and keep working.
