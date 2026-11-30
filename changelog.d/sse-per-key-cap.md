### Fixed
- Open event streams can no longer hold every connection slot of the management API. One API key may keep 8 streams open at once (a ninth closes its oldest), and when every slot is taken and the only busy connections are streams, the oldest stream is closed to make room. Clients reconnect on their own.
