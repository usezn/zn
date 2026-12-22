### Changed
- The destructive-command check limits how much it reads through `find -exec` on one command line (1,024 readings and 2 MiB of text), and refuses a line past either limit (`too_many_commands`). A few hundred `find -exec` commands joined on one line reach it.
