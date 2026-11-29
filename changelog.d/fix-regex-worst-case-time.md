### Fixed
- Long runs of one character no longer make zn-gate slow. A command made of 100 KB of digits or `<`, a project `.npmrc` of blank lines read by the install check, and a few quote, slash and space trimmers in the command checks (Node.js and Python) could take seconds to minutes of CPU. They now take milliseconds, and the verdicts are unchanged.
