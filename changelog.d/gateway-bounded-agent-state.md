### Security
- The gateway's loop detection and reputation tracking now keep a bounded amount of state per agent. An agent that has repeated an action too often stays blocked while its window is open, even when many other agent IDs appear; once 4,096 agents are active at the same time, a new agent ID is refused until an older one's window ends, and no active history is dropped to make room.
