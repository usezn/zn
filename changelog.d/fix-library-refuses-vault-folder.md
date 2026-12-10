### Security
- The library checks (`checkToolCall` in Node.js, `check_tool_call` in Python) now refuse text that targets the zn vault folder (`~/.zn`, or the folder `ZN_HOME` names), the same way the agent hooks already do. The Node.js library used to let it through.
