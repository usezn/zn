### Security
- zn no longer writes the evidence log through a symbolic link: if one is planted at the log path (for example in a shared `ZN_HOME`), zn refuses with a message naming the path and asking you to remove the link, and the file it points to is left untouched. Windows keeps its previous behaviour.
