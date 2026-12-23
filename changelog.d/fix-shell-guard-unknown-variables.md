### Security
- The shell guard now also refuses a variable it cannot know (set by a command substitution, `read`, `mapfile` or a loop over a list it cannot read) when the text right after it could complete a protected file name, the same as it refuses that name written out.
