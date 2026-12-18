### Security
- The destructive-command rules (`checkCommand()` in Node, `check_command()` in Python) no longer allow a command whose
  word has more brace alternatives than they can list. Such a word (for example a path followed by many `{,}` lists) was
  read only as written, so `rm -rf` on a protected folder spelled that way was allowed. When the command may run a program
  these rules read (rm, a shell, find, dd, chmod and the others), or the word itself may be that program, it is now refused
  as too many commands to check. Commands of other programs, such as `echo {1..9}{1..9}{1..9}{1..9}{1..9}` or
  `touch file{1..100}.txt`, are allowed as before.
