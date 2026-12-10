### Security
- The command check now reads a download piped to a shell, and a download written to a shell startup file, through a leading program that is not in the wrapper tables (for example `fakeroot`, `proxychains`, `valgrind`, `eval`, `doppler run`), the same way it already reads `rm`, `dd` and `chmod` behind such a program.
