### Security
- The destructive-command check now reads the whole target of a redirect made by a command substitution (`> $(...)/x`, backticks, `${...}`), including nested parentheses, quotes and the text after the closing parenthesis, and refuses a target that can name a block device. A substitution that is not closed is read to the end of the line.
