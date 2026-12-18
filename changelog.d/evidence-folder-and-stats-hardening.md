### Security
- `evidence verify` and `evidence pack --check` refuse a key folder, a `trusted` key folder or a public key file that
  another user owns or that group or others can write to, and say how to fix it (`chmod go-w ...`). When the default
  keys under the zn folder are used, the zn folder itself is checked too (POSIX; both packages).
- `evidence pack --out` refuses a link before it creates or changes anything, so the mode of the link's target is never
  changed (both packages).
- `zn-gate stats` (Python) reads the stats file without blocking: a named pipe at that path is reported as a damaged
  file instead of hanging the command.
