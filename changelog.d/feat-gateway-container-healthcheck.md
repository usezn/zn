### Added
- `zn healthcheck` checks that the local gateway answers, for Docker `HEALTHCHECK` and Kubernetes probes in the image that has no shell or curl. It connects to the configured address and port, sends no API key, and exits 0 when the server answers (even with an authentication error) and 1 otherwise. The Docker image now declares this health check.
