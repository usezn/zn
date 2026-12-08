### Fixed
- The command check reads the text of a command substitution written inside double quotes as a command of its own, and one it cannot read (not closed, nested more than three deep) is refused.
