### Security
- The management consensus list now holds at most 1000 pending actions (setting `consensus.max_pending`); when it is full, a new critical call is refused instead of growing memory without limit.
