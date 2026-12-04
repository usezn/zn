### Security
- The gateway keeps the loaded policy while a signed policy update is only half written (a new `.sig` before the new
  `.wasm`, or the other way round): it is replaced only once the new pair verifies, and a policy that still does not
  verify after a short grace period is unloaded only when it is not the last one under enforcement.
- Hot reload keeps working when the policy folder is removed and recreated, swapped by a rename, or is a symlink that is
  re-pointed: the folder is watched again and its policies are reloaded, so new and revoked policies take effect.
