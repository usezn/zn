### Security
- A project-scope hook install now tells the runner which hook it serves, as the user-scope install already did. Before, a PreToolUse event whose name zn could not read passed unchecked in a project install; it is now blocked, like in the user-scope install. Run `zn-gate hooks install` again in each project to pick this up.
