### Security
- A brace list in the program word is now read as the words the shell runs, repeats included. `curl{,}`,
  `c{url,url}`, `{env,curl}` and `nohup{,} curl` run curl, so a request with a secret in it now asks like plain `curl`
  instead of being allowed, and `rm{,} -rf /` and `env{,} rm -rf /` are blocked like `rm -rf /` (Node and Python).
  `{env,bash} -c "..."` has its code checked like `bash -c "..."`. Plain programs written with a brace list
  (`echo{,} hi`, `ls{,}`) are unchanged.
