### Security
- On Windows, the Node.js package identifies the machine's built-in Administrator and Guest accounts (written `LA` and `LG` in
  Windows permission strings) by asking Windows, in the checkpoint signing key check, the vault folder and pipe check and the
  check of scripts that agents run. A domain account that only shares their account number is no longer taken for them; if
  Windows cannot answer, they are treated as other accounts. An account that is the machine's built-in Administrator is now
  recognised as the current user by the checkpoint key check instead of being refused.
- On Windows, the Node.js checkpoint key check now also refuses a key or key folder owned by another account and a key folder
  that inherits permissions from its parent, and it reads permissions through the system PowerShell instead of `whoami` and
  `icacls` taken from the `SystemRoot` environment variable. The same reader now decides whether an `openssl` program is
  trusted, as in the Python package, so a key made by one package can be used and checked by the other on the same machine.
