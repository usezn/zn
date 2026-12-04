### Security
- A brace sequence is now read as the words the shell makes of it: `cur{l..l}`, `c{u..u}rl` and `cur{l..l..1}` run curl,
  so a request with a secret in it now asks like plain `curl` instead of being allowed. Sequences with a step
  (`{x..y..step}`) are expanded in the command rules too (Node and Python). The checks for dotenv runners, GnuPG and
  git now read the program word the same way, so `dotenv{x,x} run`, `gp{g,g} --export-secret-keys` and
  `g{i..i}t show HEAD:.env` are refused like the plain commands. A command whose brace words are too many for zn to
  list is refused. Brace lists and sequences that run nothing sensitive (`echo {1..3}`, `touch f{1..10}.txt`,
  `seq{,} 3`) are unchanged.
- A command with a brace word that makes more words than zn lists, any of which could start a request
  (`curl{,}{,}{,}{,}{,}{,}{,}`, `{,}{,}{,}{,}{,}{,}{,}cur{l..l}`), is now scanned whole for secrets, so a secret in its
  header asks instead of being allowed. A word made only of empty brace lists is dropped before sequences are counted.
