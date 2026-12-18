### Security
- The OpenCode project plugin no longer starts a `zn` or `node` that sits in the project. It drops every PATH entry that is, or really leads to, the project folder or the git work tree around it (absolute, relative, empty, through a link, any letter case on Windows), and when no other entry is left it blocks the call instead of letting the system search the current folder.
