### Fixed
- The destructive-command rules read `${IFS}` with a modifier of any length as the space it expands to, so `rm${IFS%<a long pattern>}-rf${IFS}/etc` is read as `rm -rf /etc`. A modifier longer than 32 characters used to hide the command. The reading takes time in proportion to the length of the command. The Node.js and the Python package read it the same way.
