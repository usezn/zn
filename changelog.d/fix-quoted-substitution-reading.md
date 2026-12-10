### Security
- The command check reads the text of a command substitution written inside double quotes as a command of its own, and one it cannot read (not closed, nested more than three deep) is refused.
- The command check expands brace lists inside a process substitution before it reads the script a shell takes from it, so `sh <(c{u,}rl URL)` is read like `sh <(curl URL)`; a line with too many substitutions or alternatives is refused.
