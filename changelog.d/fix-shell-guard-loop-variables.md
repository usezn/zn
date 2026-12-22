### Security
- The shell guard now follows the variables that `for`, `select` and `read` set, the same way it follows plain assignments: a loop variable is checked against each value it can take, and one whose values cannot be listed is treated as unknown.
