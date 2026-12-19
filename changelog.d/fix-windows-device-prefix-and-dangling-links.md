### Security
- On Windows, the shell check now refuses the `\\.\C:\...` device prefix the same way it refuses `\\?\C:\...`, with single or doubled backslashes and inside quotes, so `type \\.\C:\Users\me\.zn\config.json` can no longer read the zn state folder.
- A write through a symbolic link whose target does not exist yet is now judged by where the link leads: a dangling link into the zn folder or another protected place is refused, like the same link to an existing file. Chains of links are followed up to a limit, and a link that cannot be read is refused.
