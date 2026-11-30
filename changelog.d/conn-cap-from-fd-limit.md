### Fixed
- The management API connection cap now follows the open-file limit of the process (the limit minus 64 reserved files), and the effective cap is logged at start, so idle connections are replaced before the process runs out of file descriptors. An accept error caused by a full descriptor table also closes the oldest idle connection.
