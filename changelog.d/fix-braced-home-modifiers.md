### Security
- The zn folder (`~/.zn`) is now refused, in the Node.js and Python gates, when a command names the home folder with a braced `HOME` variable that has a modifier (`${HOME:-/x}`, `${HOME%/}`, `${HOME#}`, `${HOME/x/x}`, `${HOME:?}`, `${HOME@Q}`, `${!HOME}`). Other folders under the same variable stay allowed.
