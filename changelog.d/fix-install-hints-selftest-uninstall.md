### Fixed
- After `npm install -g zn-gate`, zn's messages name `zn` (for example `zn check` or `zn secret set NAME`) instead of `npx -y zn-gate`. A copy run through `npx` keeps the `npx` form.
- `zn-gate test` in the Python package, with no text, runs the same built-in self-test as `zn test` in the npm package (51 examples, same summary). With text, it checks that text as before.
- `zn hooks uninstall <agent>` prints the path of the launcher it keeps for other profiles, the command that removes it (`zn uninstall`), and the path of the settings backup it wrote.
