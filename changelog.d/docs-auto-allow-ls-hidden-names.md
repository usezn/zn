### Changed
- The experimental read-only auto-allow keeps allowing `ls -a` and `ls -la` of the project folder, which print the names (never the contents) of hidden entries such as `.env` or `.ssh`. The documentation now states this choice and the reasons, and a test pins it, together with the rule that `find`, `tree`, `du` and other commands that list names are not allowed.
