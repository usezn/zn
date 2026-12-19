### Security
- The Python gate now refuses the zn folder (`~/.zn`) when a command spells it with dot segments (`~/./.zn`,
  `/home/user/proj/../.zn`), repeated slashes (`$HOME//.zn`, `//home/user/.zn`) or a quoted home variable
  (`"$HOME"/.zn`), as the Node gate already did. It also refuses the folder under a macOS home (`/Users/user/.zn`) and
  under a home folder whose name contains a space. Ordinary names that only start like it (`~/.znrc`, `~/proj/.zn-notes.md`)
  stay allowed.
