### Security
- A relative name read after a `cd` into a credential folder is now checked as that credential file: `cd ~/.aws && cat credentials`, `cd ~/.ssh && cat id_r*`, and the same for the Docker, Kubernetes, GitHub CLI, Google Cloud and Azure credential files. A `cd` that zn cannot follow (a variable or a substitution) is treated as possibly leading into one of those folders.
- Protected names (credential files, the zn folder, agent configuration, `.env` files) are matched without regard to case on every platform, not only on Windows and macOS.
- `zn-gate scan` (Python) reads `.env` files whatever the case of the name and reports a linked `.env` as not read instead of skipping it in silence.
