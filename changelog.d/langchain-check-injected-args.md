### Security
- The LangChain wrapper now checks the text of every argument the wrapped tool receives, including values LangChain injects (call id, LangGraph state and store), so text in an injected argument can no longer reach the tool unchecked; runtime objects that are not text are skipped.
