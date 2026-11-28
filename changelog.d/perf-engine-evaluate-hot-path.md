### Fixed
- The local rules took about two to three times longer than needed on large texts (a 64 KB tool result): the check for protected file names now skips the slow reading of the text when it holds no such name. Verdicts are unchanged
