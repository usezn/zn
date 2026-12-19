# Diagrams

The diagrams in this directory are drawn by hand in an Excalidraw style. Each diagram has:

- an `.excalidraw` source file, which you can open and edit in Excalidraw;
- four SVG exports:
  - `*-animated-light.svg` and `*-animated-dark.svg` are the animated versions (CSS keyframes). The README embeds them with a `<picture>` element, so the light or dark one is shown to match the reader's color scheme.
  - `*-light.svg` and `*-dark.svg` are the static versions of the same drawing, with no animation. No page references them today. They are kept as the static export of each diagram, and `packages/zn-gate/test/diagram_files.test.js` checks that all four variants exist.

The text uses the Inter typeface, embedded in each SVG. The icons come from Tabler Icons. Licenses and sources are listed in [NOTICE.md](NOTICE.md).
