### Fixed
- `zn start` now opens its listen address before it creates the audit database, the first admin key file or the `data` folder, so a start that fails because the port is taken or the address is wrong leaves no files behind.
- A file where zn needs a folder (or a folder where it needs a file) is now named in the same plain words everywhere zn starts up: "it is a file, but zn needs a folder there", with the one step to take, instead of advice about permissions.

### Changed
- A `ZN_PORT` that is not a port number now stops `zn start` with one plain line, like a mistyped on/off value, instead of being ignored with a warning. An empty `ZN_PORT` still counts as not set.
