### Fixed
- Resolve glob example paths consistently in the hook policy so directory wildcards matching protected folders (such as ~/.z*/config.json) are detected on Windows as well as POSIX.
- Do not treat every relative word after an unknown cd as a credential when directory-scoped credential environment variables (AZURE_CONFIG_DIR, DOCKER_CONFIG) are set; known cd targets into those directories and known credential filenames remain blocked.
