### Security
- A tool result nested thousands of levels deep (JSON, with a secret at the bottom) made the Node hook crash with a
  stack overflow after the tool had run, so the result reached the model unchecked. A post-tool result is now checked
  down to 256 levels; whatever is nested deeper is replaced by a fixed notice and never passed on, and an answer that
  still cannot be printed becomes the same notice instead of a crash.
