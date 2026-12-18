### Security
- When the system clock is set back, the secret scrubber no longer keeps using an old value of a secret for as long as the clock stays behind. The exact-value cache now expires on a clock that only moves forward, so a changed secret is picked up after its short cache window.
- When the system clock is set back, a fixed project rules file (`zn.config.json` or `.znrules`) is reloaded after its short reload gap, instead of keeping the earlier error until the clock catches up.

### Fixed
- `zn audit` keeps its time budget when the system clock is set back during a run, so the run stops on time instead of going on for as long as the clock stays behind.
