### Fixed
- The Python `zn-gate check` no longer tells a computer without Node.js to run `npx -y zn-gate check` without saying that Node.js is needed. Without Node.js it says that the full agent hook check needs Node.js and points to the Python-only setup page.
- The Python-only setup page and the install matrix now say what `check` does in the Python package (its own guard self-test, exit `0` or `1`) and that the agent hook check needs the npm package and Node.js.
