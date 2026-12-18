### Security
- The restricted-command rule of the gateway now also covers Windows commands (`del`, `rd`, `erase`, `Remove-Item`,
  `Stop-Computer`, `Restart-Computer`, `Clear-Disk`, `diskpart`, `cipher /w`, `vssadmin delete`, `takeown`,
  `reg delete`) and reads cmd caret escapes, PowerShell backticks, quote splits, joined string literals, literal `set`
  variables and `-EncodedCommand` text before matching. It is a tripwire for common spellings, not a shell parser.
