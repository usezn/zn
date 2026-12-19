### Fixed
- The plugin repository build and its check now use the same rule for the version: only a final release (`X.Y.Z`) is accepted. Before, the build accepted a pre-release such as `1.2.3-rc.1` that the check then refused.
