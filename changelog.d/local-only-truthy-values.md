### Security
- `ZN_LOCAL_ONLY` now accepts `1`, `true`, `yes` and `on` in any case (Node.js and Python). Before, only the exact value `true` kept text local, so `ZN_LOCAL_ONLY=1` with `ZN_CLOUD=1` still sent text to the cloud. A value that is not understood is reported once and counts as on.
