### Security
- A protected file named only in the `headers=@file` or `headers=<file` part of a curl `-F` / `--form` value that already sends its own file (for example `-F 'f=@notes.txt;headers=@~/.ssh/id_ed25519'`) is now refused like any other file curl sends. Before, only the part's own file was checked, so the headers file was sent without a question.
