### Security
- The destructive-command rules (`checkCommand()` in Node, `check_command()` in Python) now read a `for` loop over a
  list of plain words once for each word. Before, `rm -rf` on a protected folder named in such a list (for example
  `for d in <folder> other; do rm -rf "$d"; done`, also written `$d`, `${d}` or with a nested loop) was allowed, because
  the loop variable was never filled in. The delete is now refused when any word of the list makes it refused. Lists of
  up to 255 different words, and nested loops of up to 256 combinations in one command, are read in full, so long loops
  with a harmless body stay allowed; a longer list is refused rather than read in part. A loop over a list that is not
  plain words (a command substitution, a glob, a variable) is read as before, and loops over harmless folders stay
  allowed.
