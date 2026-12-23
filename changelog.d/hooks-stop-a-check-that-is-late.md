### Security

- The agent hooks now stop a check that is still computing when its time is over, and block the call. Before, a command that is slow to check, such as a short command repeated for a few kilobytes, could keep the hook busy past the time limit of the agent. Where the hook has no second deadline (GitHub Copilot CLI on every system, and most other agents on Windows), the agent could then run the command without zn's answer. A command that takes this long is blocked: split it into shorter ones.
