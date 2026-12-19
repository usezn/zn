//! Process-wide TLS provider.
//!
//! The dependency tree enables two rustls crypto backends: aws-lc-rs (AWS SDK, OpenTelemetry
//! exporter, websocket client) and ring (reqwest 0.12). With more than one backend enabled and
//! no default installed, rustls 0.23 panics the first time a default-provider config is built.
//! Installing one explicitly at startup removes that dependence on feature unification.
//!
//! Cargo.toml names the rustls `prefer-post-quantum` feature, so the provider offers the hybrid
//! X25519MLKEM768 key exchange (ML-KEM-768 with X25519) first. Without naming it, the
//! preference would depend on what other crates happen to enable.

/// Installs aws-lc-rs as the process default. Safe to call more than once: if a provider is
/// already installed, it is left in place.
pub fn install_default_crypto_provider() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

#[cfg(test)]
mod tests {
    #[test]
    fn default_provider_offers_hybrid_post_quantum_key_exchange_first() {
        let provider = rustls::crypto::aws_lc_rs::default_provider();
        let first = provider.kx_groups.first().map(|group| group.name());
        assert_eq!(first, Some(rustls::NamedGroup::X25519MLKEM768));
    }
}

/// This module reads no certificate, key or config file: it only installs the process
/// default crypto provider, so a missing or unreadable TLS file cannot reach it. The
/// failure that does exist here is a second install, which must not panic or replace the
/// provider already in place.
#[cfg(test)]
mod install_tests {
    use super::*;

    #[test]
    fn installing_twice_keeps_one_working_provider() {
        install_default_crypto_provider();
        install_default_crypto_provider();
        let provider = rustls::crypto::CryptoProvider::get_default().expect("a default provider");
        assert!(!provider.kx_groups.is_empty());
    }
}
