### Fixed
- The destructive-command rules read a command written with `${IFS}` as the separator, brace lists and globs in the command name and in the targets (`dd of=/dev/sd{a,b}`, a glob that can name a system folder), text that `echo` or `printf` feeds to a shell or that is given as a here-string, a download in a command substitution that is written into a startup file or piped into a shell, and the PowerShell and cmd spellings `iex "..."`, `-EncodedCommand`, a download piped through more stages into `iex`, writes to `$PROFILE` and the cmd caret. The same forms are read by the Node.js and the Python package.

### Security
- A write to zn's own folder spelled with `${IFS}` between its words, or with a glob in the directory part (`~/.z*/config.json`), is now refused like the plain path.
