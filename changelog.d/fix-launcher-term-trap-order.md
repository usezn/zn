### Fixed
- On macOS and Linux, a hook stopped by the agent (TERM, HUP or INT) right as it starts now still answers with the block and removes its
  private output file. Before, a signal in that instant ended the launcher with no answer and could leave an empty private file in the temp folder.
