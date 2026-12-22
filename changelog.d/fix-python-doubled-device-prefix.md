### Security
- The Python gate refuses the extended-length and device prefixes (`\\?\` and `\\.\`) when every backslash is doubled in the command, quoted or not, as it already refuses the plain doubled drive path. `type \\\\?\\C:\\Users\\me\\.zn\\config.json` was allowed before. A share on another host (`\\\\server\\share`) stays allowed.
