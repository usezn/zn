### Security
- The egress check no longer scans only the first 1 MB of a request part. A WebFetch URL with a part over 1 MB is now refused (or asked about, in `ask` mode) because zn cannot check it all; before, personal data or a secret placed after the first 1 MB was not seen.
