### Security
- A `.znrules` file larger than 256 KB no longer leaves the exact-value scrubber with no values: every `secret:` line is read, so values listed past the old limit are masked again. Before, they were passed through without a message while the file's patterns stayed in force.
