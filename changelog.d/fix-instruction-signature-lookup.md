### Security
- The signed instruction files check no longer runs a `cosign` that sits inside the project or session folder, even when its folder is listed on `PATH` as an absolute path or is reached through a link; it looks for `cosign` on the rest of `PATH`, and a file with a signature is reported as not verified when none is found.
