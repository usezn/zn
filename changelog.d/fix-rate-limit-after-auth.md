### Fixed
- In the Rust gateway's management API, requests without a valid key can no longer use up the rate limit of requests that have one: the limit for authenticated requests is now per key (after authentication), and failed authentications have a small separate limit per address.
