### Security
- In the Node hooks, a brace list in the program word is now read as the words the shell runs, repeats included.
  `curl{,}`, `c{url,url}`, `{env,curl}` and `nohup{,} curl` run curl, so a request with a secret in it now asks like
  plain `curl` instead of being allowed. `{env,bash} -c "..."` has its code checked like `bash -c "..."`. Plain
  programs written with a brace list (`echo{,} hi`, `ls{,}`) are unchanged.
- In the destructive-command check (Node and Python), `rm{,} -rf /` and `env{,} rm -rf /` are blocked like
  `rm -rf /`, because a brace list in the program word is read as the words the shell runs.
- A brace word the shell runs as more words than can be listed (for example a program or a target repeated with eight
  `{,}` lists) is now refused when the command may run a program these rules read, instead of being read only as
  written. Plain programs such as `echo`, `touch`, `printf` and `ls` are unchanged (Node and Python).
- A word made only of empty brace lists (`{,}{,}{,}{,}{,}{,}{,}`) makes no word at all, as in the shell, so it no
  longer hides the program after it from the egress check (Node hooks) or the destructive-command check (Node and
  Python). A request with a secret in it after such a word now asks. This does not mean every such line is allowed:
  a line with very many nested lists can still be refused by an earlier check.
- In the Node hooks, a brace word that makes more words than can be listed and may start a request (for example
  `curl` followed by seven `{,}` lists) is now scanned whole for secrets, so a request with a secret in it asks
  instead of being allowed. The same words without a secret are still allowed.
