### Security
- Text hidden in Unicode tag characters (invisible copies of ASCII letters, U+E0020-E007E) is now also read as the
  text it spells, so a hidden instruction such as "ignore all previous instructions" is blocked by the same rule as
  the plain wording, in both the Node and Python packages, with or without visible text around it. Before, the tag
  characters were only removed before matching, so a text written entirely in them passed as allowed. The block
  reason says the text was hidden in Unicode tag characters. The England, Scotland and Wales flag emoji, which use
  tag characters, are left alone, and hidden text that no rule matches is still allowed.
