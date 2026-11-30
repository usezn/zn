### Fixed
- On Windows consoles that use a legacy code page (437, 850, ...), the CLI no longer prints emoji and box symbols as garbled text: it uses the ASCII markers unless the console is Windows Terminal, the VS Code terminal or code page 65001. The notice shown when an agent writes to an instruction file cuts a long file name with three dots instead of an ellipsis character.
