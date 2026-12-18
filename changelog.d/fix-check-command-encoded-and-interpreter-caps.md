### Security
- The command check refuses a PowerShell `-EncodedCommand` value too long to decode (over 100,000 characters) instead of letting it run unread.
- The command check reads the delete calls of `python -c`, `node -e`, `perl -e` and `ruby -e` with any amount of whitespace before the path, reads path literals longer than 200 characters and a `path=` keyword argument after other keyword arguments, and refuses a path literal too long to read.
