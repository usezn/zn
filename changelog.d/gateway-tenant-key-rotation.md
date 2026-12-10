### Added
- Experimental Rust gateway (not distributed): a tenant key can now be revoked or rotated with `POST /api/v1/tenants/revoke-key` and `POST /api/v1/tenants/rotate-key` (super-admin only). A revoked key is refused on the next request. Rotation returns a new key once and refuses the old key at once, or after an optional grace period of up to 7 days.
