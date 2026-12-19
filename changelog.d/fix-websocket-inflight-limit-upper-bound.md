### Fixed
- `server.ws_max_inflight_messages` now has an upper bound of 10000. A larger value is refused when the configuration loads, with a message that names the setting and the maximum, instead of crashing the gateway when the WebSocket limits were created.
