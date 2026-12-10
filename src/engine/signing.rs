//! Policy Signing Module
//!
//! Handles Hybrid signature verification for WASM policies:
//! 1. Ed25519 (Classic)
//! 2. ML-DSA-65 (Post-Quantum, FIPS 204)
//!
//! Policies can have .wasm.sig (Ed25519) and/or .wasm.pqs (Post-Quantum) files.

use anyhow::{anyhow, Result};
use base64::{engine::general_purpose, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use ml_dsa::{EncodedVerifyingKey, MlDsa65};
use std::path::Path;
use tracing::info;

pub struct PolicyVerifier {
    public_key: Option<VerifyingKey>,
    pq_public_key: Option<ml_dsa::VerifyingKey<MlDsa65>>,
}

impl PolicyVerifier {
    /// Create a new PolicyVerifier with an optional classic key; the PQ key comes from ZN_PQ_PUBLIC_KEY
    pub fn new(public_key_hex: Option<&str>) -> Result<Self> {
        let pq_key_hex = std::env::var("ZN_PQ_PUBLIC_KEY").ok();
        Self::with_keys(public_key_hex, pq_key_hex.as_deref())
    }

    /// A PolicyVerifier with an optional classic (Ed25519) and PQ (ML-DSA-65) public key, both hex
    pub(crate) fn with_keys(
        public_key_hex: Option<&str>,
        pq_key_hex: Option<&str>,
    ) -> Result<Self> {
        let public_key = if let Some(hex) = public_key_hex {
            let bytes = hex::decode(hex).map_err(|_| anyhow!("The policy signing key (ZN_SIGNING_PUBLIC_KEY) is not valid: it must be 64 characters (0-9 and a-f). Check the value you copied."))?;
            let key_bytes: [u8; 32] = bytes
                .try_into()
                .map_err(|_| anyhow!("The policy signing key (ZN_SIGNING_PUBLIC_KEY) is not valid: it must be 64 characters (0-9 and a-f)."))?;
            Some(VerifyingKey::from_bytes(&key_bytes)?)
        } else {
            None
        };

        // An ML-DSA-65 public key (FIPS 204). A Dilithium3 key has the same size but is not one: policies
        // signed with it fail, because their signatures cannot be decoded as ML-DSA-65.
        let pq_public_key = if let Some(hex) = pq_key_hex {
            let bytes =
                hex::decode(hex).map_err(|_| anyhow!("The post-quantum policy signing key (ZN_PQ_PUBLIC_KEY) is not valid: it must use only the characters 0-9 and a-f."))?;
            let encoded =
                EncodedVerifyingKey::<MlDsa65>::try_from(bytes.as_slice()).map_err(|_| {
                    anyhow!(
                        "The post-quantum policy signing key (ZN_PQ_PUBLIC_KEY) is not valid: ML-DSA-65 keys are {} bytes, this one has {}.",
                        EncodedVerifyingKey::<MlDsa65>::default().len(),
                        bytes.len()
                    )
                })?;
            Some(ml_dsa::VerifyingKey::<MlDsa65>::decode(&encoded))
        } else {
            None
        };

        if pq_public_key.is_some() {
            info!("Post-Quantum Policy Verification enabled (ML-DSA-65)");
        }

        Ok(Self {
            public_key,
            pq_public_key,
        })
    }

    /// Verify a policy signature (Classic and/or PQ)
    pub fn verify(&self, wasm_bytes: &[u8], wasm_path: &Path) -> Result<()> {
        let mut verified_at_least_one = false;

        // 1. Verify Classic Signature (Ed25519)
        if let Some(pk) = &self.public_key {
            let sig_path = wasm_path.with_extension("wasm.sig");
            if !sig_path.exists() {
                return Err(anyhow!(
                    "The policy file {} has no signature file ({}), so zn did not load it. Add the signature file or remove the signing key setting.",
                    crate::user_errors::display_path(wasm_path),
                    crate::user_errors::display_path(&sig_path)
                ));
            }

            let sig_b64 = std::fs::read_to_string(&sig_path).map_err(|e| {
                anyhow!(
                    "zn could not read the policy signature file: {}",
                    crate::user_errors::plain_text(&e.to_string())
                )
            })?;

            let sig_bytes = general_purpose::STANDARD
                .decode(sig_b64.trim())
                .map_err(|_| anyhow!("The policy signature is damaged (it cannot be read). Sign the policy file again."))?;

            let signature = Signature::from_slice(&sig_bytes).map_err(|_| {
                anyhow!(
                    "The policy signature is damaged (wrong format). Sign the policy file again."
                )
            })?;

            pk.verify(wasm_bytes, &signature)
                .map_err(|_| anyhow!("The policy signature does not match the policy file, so zn did not load it. Sign the file again or use the matching signing key."))?;

            info!("Classic signature (Ed25519) verified for {:?}", wasm_path);
            verified_at_least_one = true;
        }

        // 2. Verify Post-Quantum Signature (ML-DSA-65)
        if let Some(pq_pk) = &self.pq_public_key {
            let sig_path = wasm_path.with_extension("wasm.pqs");
            if !sig_path.exists() {
                // If PQ key is configured, PQ signature is MANDATORY
                return Err(anyhow!(
                    "The policy file {} needs a second (post-quantum) signature and has none ({}). Add the signature file or remove ZN_PQ_PUBLIC_KEY.",
                    crate::user_errors::display_path(wasm_path),
                    crate::user_errors::display_path(&sig_path)
                ));
            }

            let sig_b64 = std::fs::read_to_string(&sig_path).map_err(|e| {
                anyhow!(
                    "zn could not read the post-quantum signature file: {}",
                    crate::user_errors::plain_text(&e.to_string())
                )
            })?;

            let sig_bytes = general_purpose::STANDARD
                .decode(sig_b64.trim())
                .map_err(|_| anyhow!("The post-quantum policy signature is damaged (it cannot be read). Sign the policy file again."))?;

            let signature = ml_dsa::Signature::<MlDsa65>::try_from(sig_bytes.as_slice())
                .map_err(|_| anyhow!("The post-quantum policy signature is damaged (wrong format). Sign the policy file again."))?;

            ml_dsa::Verifier::verify(pq_pk, wasm_bytes, &signature)
                .map_err(|_| anyhow!("The post-quantum policy signature does not match the policy file, so zn did not load it. Sign the file again or use the matching key."))?;

            info!(
                "Post-Quantum signature (ML-DSA-65) verified for {:?}",
                wasm_path
            );
            verified_at_least_one = true;
        }

        if !verified_at_least_one && (self.public_key.is_some() || self.pq_public_key.is_some()) {
            return Err(anyhow!(
                "zn could not verify the signature of this policy file, so it did not load it. Check the policy signing key settings."
            ));
        }

        Ok(())
    }
    /// Verify the signatures over the in-memory `wasm_bytes`, run `check` on
    /// them, and only then save them at `wasm_path` (atomically, see
    /// `write_policy_file`). When the verification or the check fails nothing
    /// is written and a file already at `wasm_path` is left untouched.
    pub fn verify_then_write(
        &self,
        wasm_bytes: &[u8],
        wasm_path: &Path,
        check: impl FnOnce(&[u8]) -> Result<()>,
    ) -> Result<()> {
        self.verify(wasm_bytes, wasm_path)?;
        check(wasm_bytes)?;
        super::policy_file::write_policy_file(wasm_path, wasm_bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::PolicyVerifier;
    use std::path::{Path, PathBuf};

    // RFC 8032, section 7.1, TEST 2 (one-byte message 0x72).
    const PUBLIC_KEY_HEX: &str = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";
    const MESSAGE: &[u8] = &[0x72];
    const SIGNATURE_B64: &str =
        "kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA==";
    // Same signature with the scalar S replaced by S + L (the group order):
    // a non-canonical encoding that must be rejected.
    const NON_CANONICAL_SIGNATURE_B64: &str =
        "kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadr1LbdBWXirxhssLrau6/ygOHsurrQwKu6wDSkWErsMEA==";

    fn policy_with_signature(dir: &Path, signature_b64: Option<&str>) -> PathBuf {
        let wasm_path = dir.join("policy.wasm");
        std::fs::write(&wasm_path, MESSAGE).unwrap();
        if let Some(sig) = signature_b64 {
            std::fs::write(dir.join("policy.wasm.sig"), format!("{sig}\n")).unwrap();
        }
        wasm_path
    }

    fn verifier() -> PolicyVerifier {
        let v = PolicyVerifier::new(Some(PUBLIC_KEY_HEX)).unwrap();
        assert!(
            v.pq_public_key.is_none(),
            "these tests expect ZN_PQ_PUBLIC_KEY to be unset"
        );
        v
    }

    #[test]
    fn ed25519_accepts_rfc8032_signature() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(SIGNATURE_B64));
        verifier().verify(MESSAGE, &wasm).unwrap();
    }

    #[test]
    fn ed25519_rejects_modified_policy() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(SIGNATURE_B64));
        assert!(verifier().verify(&[0x73], &wasm).is_err());
    }

    #[test]
    fn ed25519_rejects_modified_signature() {
        let mut sig =
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, SIGNATURE_B64)
                .unwrap();
        sig[0] ^= 0x01;
        let tampered = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &sig);
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(&tampered));
        assert!(verifier().verify(MESSAGE, &wasm).is_err());
    }

    #[test]
    fn ed25519_rejects_non_canonical_scalar() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(NON_CANONICAL_SIGNATURE_B64));
        assert!(verifier().verify(MESSAGE, &wasm).is_err());
    }

    #[test]
    fn ed25519_rejects_wrong_length_signature() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some("AAAA"));
        assert!(verifier().verify(MESSAGE, &wasm).is_err());
    }

    #[test]
    fn ed25519_requires_signature_file() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), None);
        assert!(verifier().verify(MESSAGE, &wasm).is_err());
    }

    #[test]
    fn rejects_malformed_public_key() {
        assert!(PolicyVerifier::new(Some("00")).is_err());
        assert!(PolicyVerifier::new(Some("not hex")).is_err());
    }

    // ML-DSA-65: a key pair from a fixed seed, so the tests need no randomness.
    fn ml_dsa_key() -> ml_dsa::SigningKey<ml_dsa::MlDsa65> {
        ml_dsa::SigningKey::<ml_dsa::MlDsa65>::from_seed(&ml_dsa::Seed::from([7u8; 32]))
    }

    fn ml_dsa_verifier(sk: &ml_dsa::SigningKey<ml_dsa::MlDsa65>) -> PolicyVerifier {
        use ml_dsa::Keypair;
        let vk = sk.verifying_key().encode();
        PolicyVerifier::with_keys(None, Some(&hex::encode(vk.as_slice()))).unwrap()
    }

    fn pq_policy(dir: &Path, message: &[u8], signature: Option<&[u8]>) -> PathBuf {
        let wasm_path = dir.join("policy.wasm");
        std::fs::write(&wasm_path, message).unwrap();
        if let Some(sig) = signature {
            let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, sig);
            std::fs::write(dir.join("policy.wasm.pqs"), format!("{b64}\n")).unwrap();
        }
        wasm_path
    }

    fn ml_dsa_sign(sk: &ml_dsa::SigningKey<ml_dsa::MlDsa65>, message: &[u8]) -> Vec<u8> {
        use ml_dsa::Signer;
        let sig: ml_dsa::Signature<ml_dsa::MlDsa65> = sk.sign(message);
        sig.encode().as_slice().to_vec()
    }

    #[test]
    fn ml_dsa_accepts_signature() {
        let sk = ml_dsa_key();
        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, Some(&ml_dsa_sign(&sk, MESSAGE)));
        ml_dsa_verifier(&sk).verify(MESSAGE, &wasm).unwrap();
    }

    #[test]
    fn ml_dsa_rejects_modified_policy_or_signature() {
        let sk = ml_dsa_key();
        let sig = ml_dsa_sign(&sk, MESSAGE);
        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, Some(&sig));
        assert!(ml_dsa_verifier(&sk).verify(&[0x73], &wasm).is_err());
        let mut tampered = sig.clone();
        tampered[10] ^= 0x01;
        let dir2 = tempfile::tempdir().unwrap();
        let wasm2 = pq_policy(dir2.path(), MESSAGE, Some(&tampered));
        assert!(ml_dsa_verifier(&sk).verify(MESSAGE, &wasm2).is_err());
    }

    #[test]
    fn ml_dsa_requires_signature_file_and_a_key_of_the_right_size() {
        let sk = ml_dsa_key();
        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, None);
        assert!(ml_dsa_verifier(&sk).verify(MESSAGE, &wasm).is_err());
        assert!(PolicyVerifier::with_keys(None, Some("00")).is_err());
    }

    #[test]
    fn ml_dsa_refuses_a_dilithium3_signature() {
        // An earlier Dilithium3 signature is 3293 bytes; ML-DSA-65 signatures are 3309, so it cannot be decoded.
        let sk = ml_dsa_key();
        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, Some(&[0u8; 3293]));
        assert!(ml_dsa_verifier(&sk).verify(MESSAGE, &wasm).is_err());
    }

    fn files_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    fn ed_key() -> ed25519_dalek::SigningKey {
        ed25519_dalek::SigningKey::from_bytes(&[9u8; 32])
    }

    fn ed_verifier(sk: &ed25519_dalek::SigningKey) -> PolicyVerifier {
        PolicyVerifier::with_keys(Some(&hex::encode(sk.verifying_key().to_bytes())), None).unwrap()
    }

    fn write_ed_sig(dir: &Path, sk: &ed25519_dalek::SigningKey, signed: &[u8]) {
        use ed25519_dalek::Signer;
        let sig = sk.sign(signed);
        let b64 =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, sig.to_bytes());
        std::fs::write(dir.join("p.wasm.sig"), b64).unwrap();
    }

    #[test]
    fn bad_signature_writes_nothing() {
        let sk = ed_key();
        let dir = tempfile::tempdir().unwrap();
        write_ed_sig(dir.path(), &sk, b"other policy");
        let path = dir.path().join("p.wasm");
        let r = ed_verifier(&sk).verify_then_write(b"new policy", &path, |_| Ok(()));
        assert!(r.is_err());
        assert_eq!(files_in(dir.path()), vec!["p.wasm.sig"]);
    }

    #[test]
    fn bad_signature_keeps_the_existing_policy() {
        let sk = ed_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.wasm");
        std::fs::write(&path, b"old policy").unwrap();
        write_ed_sig(dir.path(), &sk, b"other policy");
        let r = ed_verifier(&sk).verify_then_write(b"new policy", &path, |_| Ok(()));
        assert!(r.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"old policy");
        assert_eq!(files_in(dir.path()), vec!["p.wasm", "p.wasm.sig"]);
    }

    #[test]
    fn good_signature_is_written_without_leftovers() {
        let sk = ed_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.wasm");
        std::fs::write(&path, b"old policy").unwrap();
        write_ed_sig(dir.path(), &sk, b"new policy");
        ed_verifier(&sk)
            .verify_then_write(b"new policy", &path, |_| Ok(()))
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new policy");
        assert_eq!(files_in(dir.path()), vec!["p.wasm", "p.wasm.sig"]);
    }

    #[test]
    fn a_failed_check_writes_nothing() {
        let sk = ed_key();
        let dir = tempfile::tempdir().unwrap();
        write_ed_sig(dir.path(), &sk, b"new policy");
        let path = dir.path().join("p.wasm");
        let r = ed_verifier(&sk).verify_then_write(b"new policy", &path, |_| {
            Err(anyhow::anyhow!("not valid WASM"))
        });
        assert!(r.is_err());
        assert_eq!(files_in(dir.path()), vec!["p.wasm.sig"]);
    }

    #[test]
    fn missing_pq_signature_is_rejected_and_nothing_is_written() {
        let sk = ml_dsa_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("policy.wasm");
        let r = ml_dsa_verifier(&sk).verify_then_write(MESSAGE, &path, |_| Ok(()));
        assert!(r.is_err());
        assert!(files_in(dir.path()).is_empty());
    }

    #[test]
    fn pq_signed_policy_is_written() {
        let sk = ml_dsa_key();
        let dir = tempfile::tempdir().unwrap();
        let path = pq_policy(dir.path(), b"old", Some(&ml_dsa_sign(&sk, MESSAGE)));
        ml_dsa_verifier(&sk)
            .verify_then_write(MESSAGE, &path, |_| Ok(()))
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), MESSAGE);
    }

    // ── Small error branches ────────────────────────────────────────

    fn error_of(result: anyhow::Result<PolicyVerifier>) -> String {
        result.err().expect("must fail").to_string()
    }

    #[test]
    fn key_errors_name_the_problem() {
        assert!(
            error_of(PolicyVerifier::with_keys(Some("zz"), None)).contains("ZN_SIGNING_PUBLIC_KEY")
        );
        assert!(error_of(PolicyVerifier::with_keys(Some("00"), None)).contains("64 characters"));
        assert!(error_of(PolicyVerifier::with_keys(None, Some("zz"))).contains("ZN_PQ_PUBLIC_KEY"));
        let msg = error_of(PolicyVerifier::with_keys(None, Some("00")));
        assert!(msg.contains("ML-DSA-65") && msg.contains("has 1"), "{msg}");
    }

    #[test]
    fn a_verifier_without_keys_accepts_unsigned_policies() {
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), None);
        PolicyVerifier::with_keys(None, None)
            .unwrap()
            .verify(MESSAGE, &wasm)
            .expect("no key configured means nothing to verify");
    }

    #[test]
    fn classic_signature_problems_are_reported_distinctly() {
        let verifier = PolicyVerifier::with_keys(Some(PUBLIC_KEY_HEX), None).unwrap();
        let message_of = |dir: &Path, wasm: &Path, body: &[u8]| {
            let _ = dir;
            verifier.verify(body, wasm).unwrap_err().to_string()
        };

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), None);
        assert!(message_of(dir.path(), &wasm, MESSAGE).contains("has no signature file"));

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some("***not base64***"));
        assert!(message_of(dir.path(), &wasm, MESSAGE)
            .contains("signature is damaged (it cannot be read)"));

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some("AAAA"));
        assert!(
            message_of(dir.path(), &wasm, MESSAGE).contains("signature is damaged (wrong format)")
        );

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(SIGNATURE_B64));
        assert!(message_of(dir.path(), &wasm, &[0x73])
            .contains("signature does not match the policy file"));

        // A signature path that cannot be read as a file (here a directory).
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), None);
        std::fs::create_dir(dir.path().join("policy.wasm.sig")).unwrap();
        assert!(message_of(dir.path(), &wasm, MESSAGE)
            .contains("could not read the policy signature file"));
    }

    #[test]
    fn post_quantum_signature_problems_are_reported_distinctly() {
        let sk = ml_dsa_key();
        let verifier = ml_dsa_verifier(&sk);

        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, None);
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(
            msg.contains("needs a second (post-quantum) signature"),
            "{msg}"
        );

        std::fs::write(dir.path().join("policy.wasm.pqs"), "***not base64***").unwrap();
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(
            msg.contains("policy signature is damaged (it cannot be read)"),
            "{msg}"
        );

        let wasm = pq_policy(dir.path(), MESSAGE, Some(&[1u8, 2, 3]));
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(
            msg.contains("policy signature is damaged (wrong format)"),
            "{msg}"
        );

        let good = ml_dsa_sign(&sk, MESSAGE);
        let wasm = pq_policy(dir.path(), MESSAGE, Some(&good));
        verifier.verify(MESSAGE, &wasm).unwrap();
        let msg = verifier.verify(&[0x73], &wasm).unwrap_err().to_string();
        assert!(
            msg.contains("signature does not match the policy file"),
            "{msg}"
        );

        std::fs::remove_file(dir.path().join("policy.wasm.pqs")).unwrap();
        std::fs::create_dir(dir.path().join("policy.wasm.pqs")).unwrap();
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(
            msg.contains("could not read the post-quantum signature file"),
            "{msg}"
        );
    }

    #[test]
    fn verify_then_write_stops_at_a_failing_check_and_keeps_the_old_file() {
        let sk = ed_key();
        let verifier = ed_verifier(&sk);
        let dir = tempfile::tempdir().unwrap();
        let wasm = dir.path().join("p.wasm");
        std::fs::write(&wasm, b"old policy").unwrap();
        write_ed_sig(dir.path(), &sk, b"new policy");
        let err = verifier
            .verify_then_write(b"new policy", &wasm, |_| {
                Err(anyhow::anyhow!("compile failed"))
            })
            .unwrap_err();
        assert!(err.to_string().contains("compile failed"));
        assert_eq!(std::fs::read(&wasm).unwrap(), b"old policy");
    }
}
