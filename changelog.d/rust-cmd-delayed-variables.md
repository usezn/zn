### Security
- The Rust gateway now also expands `!name!` (cmd delayed expansion) from earlier `set name=value` commands on the same line, as it already did for `%name%`, so `set p=shut&& set q=down&& !p!!q! /s` is refused like the `%p%%q%` spelling. A `!` with no matching earlier `set` (`echo Hello!`) is left alone.
