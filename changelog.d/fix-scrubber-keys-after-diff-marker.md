### Fixed
- The secret scrubber no longer leaves a key whole when a diff marker comes right before it. A removed line that starts with a provider key (`-PMAK-…`, `-SG.…`, `-dt0c01.…`, `-glsa_…`, `-ntn_…`, `-xkeysib-…`) is now redacted in Node and Python like the same key on a context line, and an added or removed `+TOKEN=…`, `-TOKEN: …` or `+export API_KEY=…` line is read as the assignment it is.
