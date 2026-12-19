### Security
- The Node evidence checkpoint code on Windows starts whoami.exe and icacls.exe from the kernel system folder, not from the SystemRoot, SYSTEMROOT or windir environment variables, which project settings can set.
