### Fixed
- The release SBOM check now applies the project licence allowlist to every component (an expression needs an allowed id, a missing licence or an unknown id fails) and rejects duplicate and malformed components, naming the component and the reason.
