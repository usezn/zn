### Security
- The destructive-command check no longer treats a very long shell glob as matching nothing. A glob too long to check exactly is now treated as possibly matching protected paths (system folders, disk devices, shell startup files), so it gets the same verdict as the same glob written short. Both the npm and the Python packages.
