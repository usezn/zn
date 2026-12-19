### Security
- The Rust gateway's log redaction masks a whole provider key inside a JSON string when the key is cut by a no-break
  space, a line or paragraph separator, or a zero-width character written as a `\uXXXX` escape (a GitHub fine-grained
  token or a webhook signing secret could stay partly visible in the log), and the scrubber masks an Azure
  `AccountKey=` value cut by a line break in prose or in a connection string.
