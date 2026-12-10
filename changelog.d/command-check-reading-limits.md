### Changed
- The command check now refuses a command line it cannot read in full instead of reading part of it: more than 200 command substitutions inside double quotes, more than 64 `find -exec` actions, or 300 or more variable assignments in front of a command. Agents that build very long generated command lines may see these refused; split them into shorter commands.
