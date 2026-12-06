### Changed
- The npm README now has a "Behind a proxy" section: the npm package uses the proxy only with `NODE_USE_ENV_PROXY=1` together with `HTTPS_PROXY` (opt-in), on Node.js 24.5.0 or later on the 24.x line, or 22.21.0 or later on 22.x; the Python package follows `HTTPS_PROXY` by default.
