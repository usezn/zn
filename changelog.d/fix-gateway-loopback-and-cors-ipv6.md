### Fixed
- `zn dashboard` now connects to `127.0.0.1` instead of `localhost`, so the API key can no longer reach another program that listens on the same port of `::1`.
- The default allowed browser origins now include `http://[::1]:5173` and `http://[::1]:9090`, like the WebSocket default. An allowed origin that cannot be used is now reported in the log instead of being dropped silently.
- `zn shield scan` checks both `127.0.0.1` and `::1`, so it finds services that listen on IPv6 only and works on Windows. It no longer calls every listener "exposed": it reports what is listening and says that it cannot tell whether a service is also reachable from other machines.
