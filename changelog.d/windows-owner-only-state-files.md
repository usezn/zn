### Security
- On Windows, the evidence log, the statistics file and the settings file (`config.json`) now get an explicit owner-only access list, as the vault and the evidence pack already did. Before, they took the access list of their folder, which for a `ZN_HOME` outside your user profile can let other local accounts read them.
