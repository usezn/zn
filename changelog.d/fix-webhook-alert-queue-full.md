### Fixed
- The Rust gateway no longer piles up waiting tasks when a webhook is slow or down: alerts that do not fit in the queue are dropped and counted in `zn_webhook_alerts_dropped_total`, with one warning per burst.
