### Security
- A hook that fails while writing its answer, after it has decided, now answers as it does for any other failure: a tool call is blocked, a tool result is hidden, and a Stop check asks. Before, the error ended in a bare refusal that Claude Code does not apply to tool results, so output that zn would have hidden could reach the agent.
