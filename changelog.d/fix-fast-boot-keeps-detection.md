### Fixed
- Experimental Rust gateway (not distributed): `ZN_FAST_BOOT=0` (or `false`, `no`, `off`, or an empty value) no longer counts as asking for fast boot, which replaces the neural model with a stub and turns the neural check off; only `1`, `true`, `yes` and `on` do, and any other word stops the gateway at start with a message.
