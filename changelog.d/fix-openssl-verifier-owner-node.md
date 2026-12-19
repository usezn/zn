### Security
- Evidence checkpoints on Windows: the OpenSSL binary used to verify signatures is also refused when an ordinary account owns it, not only when that account can write it. An owner can always change the permissions of its file, so the access list alone did not stop a replacement. The Node package now applies the same owner rule as the Python package.
