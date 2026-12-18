### Fixed
- Setting the gateway bind address to an IPv6 address such as `::1` or `::` made it fail at startup with an invalid address error. IPv6 addresses are now accepted, with or without brackets.
