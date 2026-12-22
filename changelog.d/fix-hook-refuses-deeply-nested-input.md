### Fixed
- The hooks give the agent a refusal in every case where zn has to block a tool call, also when zn cannot finish reading the call.
- A tool call that names more than 500 files is now refused, because they cannot all be checked within the time limit of the hook. Name fewer files in each call.
