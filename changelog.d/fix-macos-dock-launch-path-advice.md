### Fixed
- On a Mac, when an agent started from the Dock, Finder or Spotlight cannot find `zn` or Node.js (it gets a short system PATH), the project hook still blocks the call, but now says that this is the likely cause and that the agent should be started from a terminal, instead of telling you to install zn-gate again. `zn-gate init` and the troubleshooting guide no longer suggest `~/.zshrc` for those agents.
- The project hook no longer needs `readlink -f` (missing before macOS 12.3), so a `zn` or `node` that is a link, as with a global npm install, is trusted on older macOS versions too.
