### Security
- The Python `analyze_cloud()` now refuses to send text, raising `ValueError`, while `ZN_LOCAL_ONLY` is on; before, it sent the text anyway.
