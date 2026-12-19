### Security
- The Python gate now also expands `!name!` (cmd delayed expansion) from an earlier `set name=value` in the same command, as it already did for `%name%`, so `set X=.env & type !X!` is refused like the `%X%` spelling. A `!` with no matching earlier `set` (`echo Hello!`) is left alone, and the expansion is bounded and fails closed. Rules version 2026-12-19.3 in Python and Node.
