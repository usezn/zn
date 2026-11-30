### Security
- The gateway no longer writes a configured webhook URL to its log when a failing webhook's reply echoes it percent-encoded or JSON-escaped (for example with `%2F` or `\/`); every spelling is replaced by the host-only form, as the plain URL already was. The reply is still read up to 64 KiB and logged capped at 512 bytes.
