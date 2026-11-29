### Security
- A hook settings file that is present but cannot be read (for example, caught half-written while it is being replaced) now applies the strict settings, every destructive-command rule and the other protective checks on, instead of no settings. zn prints one line on stderr when this happens.
- zn refuses to rewrite a `config.json` it cannot parse, so a cloud-key or stats-share change can no longer drop the hook settings in it, and it writes that file atomically.
