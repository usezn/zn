### Security
- Experimental Rust gateway (not distributed): text hidden in Unicode tag characters (invisible copies of ASCII
  letters, U+E0020-E007E) is now also read as the text it spells, as in the Node.js and Python packages, so a hidden
  instruction such as "ignore all previous instructions" is blocked by the same rule as the plain wording, with or
  without visible text around it. Before, the gateway only removed tag characters before matching, so a text written
  entirely in them passed as allowed. The block reason says the text was hidden in Unicode tag characters. The
  England, Scotland and Wales flag emoji, which use tag characters, are left alone, hidden text that no rule matches
  is still allowed, and the content the gateway forwards is unchanged.
