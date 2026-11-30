### Fixed
- `scripts/verify-release.sh` reports `CANNOT CHECK` with a one-line `gh auth login` hint when there is no `gh` session, instead of a failed download, and says how to create a virtual environment when pip refuses to install `pypi-attestations`.
