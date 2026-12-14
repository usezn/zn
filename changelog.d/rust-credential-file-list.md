### Fixed
- The Rust engine's local file rule now also blocks `~/.npmrc`, `~/.netrc`, `~/.kube/config`, `~/.docker/config.json` and `~/.zn/vault.json`, in every home spelling (`~`, `$HOME`, `${HOME}` or the full path), as the Node hook already did.
