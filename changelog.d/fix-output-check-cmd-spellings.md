### Security
- The hook check on tool output now runs its full rules on text that names a protected file in a cmd.exe spelling, such as `type .e^nv` or `type .e%x%nv`. A quick test in front of the rules skipped those texts, so the note about them was not shown. Commands were already checked and are not affected.
