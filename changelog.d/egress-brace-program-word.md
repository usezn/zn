### Security
- A brace list in the program word is now read as the words the shell runs, repeats included. `curl{,}`,
  `c{url,url}`, `{env,curl}` and `nohup{,} curl` run curl, so a request with a secret in it now asks like plain `curl`
  instead of being allowed, and `rm{,} -rf /` and `env{,} rm -rf /` are blocked like `rm -rf /` (Node and Python).
  `{env,bash} -c "..."` has its code checked like `bash -c "..."`. Plain programs written with a brace list
  (`echo{,} hi`, `ls{,}`) are unchanged.
- A brace word the shell runs as more words than can be listed (for example a program or a target repeated with eight
  `{,}` lists) is now refused when the command may run a program these rules read, instead of being read only as
  written. Plain programs such as `echo`, `touch`, `printf` and `ls` are unchanged (Node and Python).
- A word made only of empty brace lists (`{,}{,}{,}{,}{,}{,}{,}`) makes no word at all, as in the shell, however many
  lists it has: the next word is read as the program. Before, such a word could count as too many words and hide a
  `curl` after it, so a request with a secret in it was allowed (Node and Python).
