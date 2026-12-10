### Changed
- The `checkCommand` function of the Node.js package now has a TypeScript declaration. A new test compiles a strict TypeScript consumer against every name in the shipped type definitions, and fails if a public export of `zn-gate` has no declaration.
