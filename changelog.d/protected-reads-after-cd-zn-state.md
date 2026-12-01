### Security
- A file read after a `cd` is now refused when the folder the `cd` leads to makes it part of zn's own state folder (for example `cd ~ && cat .zn/config.json`), including when the `cd` goes somewhere zn cannot follow. Credential files and `.env` files were already covered.
