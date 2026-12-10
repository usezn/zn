### Fixed
- The token map of the PII and secret scrubber is now shared by every git work tree of one repository, so markers an agent saw in your main checkout also resolve in a second work tree. Submodules and plain repositories keep their own map, and existing maps are unchanged.
