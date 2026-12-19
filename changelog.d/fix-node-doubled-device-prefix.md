### Security
- The Node gate refuses the extended-length and device prefixes (`\\?\` and `\\.\`) when every backslash is doubled, as it already refuses the single forms: `\\\\?\\C:\\Users\\me\\.zn\\config.json` and the doubled `Volume{...}` and `PhysicalDrive0` forms were not mapped to a drive. A share on another host (`\\\\server\\share`) and the null device stay allowed.
