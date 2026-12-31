### Fixed
- Python: a shell word such as `$'\xm'` or `$'C:\users'`, with no hexadecimal digits after `\x`, `\u` or `\U`, no longer makes the command check refuse the command for having too many commands. It is now read as the Node.js check reads it.
