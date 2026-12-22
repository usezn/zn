### Security
- The command check (Node and Python) no longer lets four kinds of line through unread.
  An unquoted variable in an argument is now split into words as bash and sh split it, so `X="/tmp /etc"; rm -rf $X` is blocked. It is also still read as one word, as zsh keeps it; a quoted `"$X"` is only read as one word.
  A variable whose value is longer than 64 KB is no longer forgotten: a command that uses it is refused (the limit was 8 KB, and past it the variable was ignored).
  `printf` now reads all of its arguments instead of the first 32 uses of its format; text over the 200 KB check limit is refused.
  A PowerShell download piped to `iex` is caught however long the URL or the stages between them are, including a `;` inside the quoted or parenthesised download argument; before, a pipe more than 300 characters after the downloader was missed.
