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

/// Largest policy file read (WASM) and largest signature file read.
pub(crate) const MAX_POLICY_FILE_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAX_SIGNATURE_FILE_BYTES: u64 = 1024 * 1024;

/// Read a regular file in one go: the path is opened once, without following a symbolic link and
/// without blocking on a named pipe, the opened handle is checked to be a regular file within `cap`
/// bytes, and the bytes are read from that same handle. Nothing about the path is trusted between
/// the check and the read, so the file cannot be swapped in between. The error is a plain reason.
pub(crate) fn read_regular_file_capped(
    path: &Path,
    cap: u64,
) -> std::result::Result<Vec<u8>, String> {
    use std::io::Read;
    let plain = |e: &std::io::Error| crate::user_errors::plain_text(&e.to_string());
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC);
    }
    let file = opts.open(path).map_err(|e| {
        #[cfg(unix)]
        if e.raw_os_error() == Some(libc::ELOOP) {
            return "it is a symbolic link, not a regular file".to_string();
        }
        plain(&e)
    })?;
    let meta = file.metadata().map_err(|e| plain(&e))?;
    if meta.is_dir() {
        return Err("it is a folder, not a file".to_string());
    }
    if !meta.is_file() {
        return Err("it is not a regular file".to_string());
    }
    if meta.len() > cap {
        return Err(format!("it is larger than {cap} bytes"));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    // A regular file never returns EAGAIN, so O_NONBLOCK needs no clearing; `take` bounds a file
    // that grows while it is read.
    file.take(cap + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| plain(&e))?;
    if bytes.len() as u64 > cap {
        return Err(format!("it is larger than {cap} bytes"));
    }
    Ok(bytes)
}

/// Read a signature file as text (see `read_regular_file_capped`).
fn read_signature_file(path: &Path, what: &str) -> Result<String> {
    let bytes = read_regular_file_capped(path, MAX_SIGNATURE_FILE_BYTES)
        .map_err(|why| anyhow!("Failed to read {what}: {why}"))?;
    String::from_utf8(bytes).map_err(|_| anyhow!("Failed to read {what}: it is not valid text"))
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
            let bytes = hex::decode(hex).map_err(|e| anyhow!("Invalid public key hex: {}", e))?;
            let key_bytes: [u8; 32] = bytes
                .try_into()
                .map_err(|_| anyhow!("Public key must be 32 bytes"))?;
            Some(VerifyingKey::from_bytes(&key_bytes)?)
        } else {
            None
        };

        // An ML-DSA-65 public key (FIPS 204). A Dilithium3 key has the same size but is not one: policies
        // signed with it fail, because their signatures cannot be decoded as ML-DSA-65.
        let pq_public_key = if let Some(hex) = pq_key_hex {
            let bytes =
                hex::decode(hex).map_err(|e| anyhow!("Invalid PQ public key hex: {}", e))?;
            let encoded =
                EncodedVerifyingKey::<MlDsa65>::try_from(bytes.as_slice()).map_err(|_| {
                    anyhow!(
                        "Invalid PQ public key: an ML-DSA-65 public key is {} bytes, got {}",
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
                return Err(anyhow!("Missing required signature file: {:?}", sig_path));
            }

            let sig_b64 = read_signature_file(&sig_path, "signature file")?;

            let sig_bytes = general_purpose::STANDARD
                .decode(sig_b64.trim())
                .map_err(|e| anyhow!("Invalid signature base64: {}", e))?;

            let signature = Signature::from_slice(&sig_bytes)
                .map_err(|e| anyhow!("Invalid signature format: {}", e))?;

            pk.verify(wasm_bytes, &signature)
                .map_err(|_| anyhow!("Classic signature mismatch for policy"))?;

            info!("Classic signature (Ed25519) verified for {:?}", wasm_path);
            verified_at_least_one = true;
        }

        // 2. Verify Post-Quantum Signature (ML-DSA-65)
        if let Some(pq_pk) = &self.pq_public_key {
            let sig_path = wasm_path.with_extension("wasm.pqs");
            if !sig_path.exists() {
                // If PQ key is configured, PQ signature is MANDATORY
                return Err(anyhow!(
                    "Post-Quantum signature REQUIRED but missing: {:?}",
                    sig_path
                ));
            }

            let sig_b64 = read_signature_file(&sig_path, "PQ signature file")?;

            let sig_bytes = general_purpose::STANDARD
                .decode(sig_b64.trim())
                .map_err(|e| anyhow!("Invalid PQ signature base64: {}", e))?;

            let signature = ml_dsa::Signature::<MlDsa65>::try_from(sig_bytes.as_slice())
                .map_err(|_| anyhow!("Invalid PQ signature format"))?;

            ml_dsa::Verifier::verify(pq_pk, wasm_bytes, &signature)
                .map_err(|_| anyhow!("Post-Quantum signature mismatch for policy"))?;

            info!(
                "Post-Quantum signature (ML-DSA-65) verified for {:?}",
                wasm_path
            );
            verified_at_least_one = true;
        }

        if !verified_at_least_one && (self.public_key.is_some() || self.pq_public_key.is_some()) {
            return Err(anyhow!(
                "Policy signatures configured but verification failed"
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
        assert!(error_of(PolicyVerifier::with_keys(Some("zz"), None))
            .contains("Invalid public key hex"));
        assert!(error_of(PolicyVerifier::with_keys(Some("00"), None)).contains("32 bytes"));
        assert!(error_of(PolicyVerifier::with_keys(None, Some("zz")))
            .contains("Invalid PQ public key hex"));
        let msg = error_of(PolicyVerifier::with_keys(None, Some("00")));
        assert!(msg.contains("ML-DSA-65") && msg.contains("got 1"), "{msg}");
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
        assert!(message_of(dir.path(), &wasm, MESSAGE).contains("Missing required signature file"));

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some("***not base64***"));
        assert!(message_of(dir.path(), &wasm, MESSAGE).contains("Invalid signature base64"));

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some("AAAA"));
        assert!(message_of(dir.path(), &wasm, MESSAGE).contains("Invalid signature format"));

        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), Some(SIGNATURE_B64));
        assert!(message_of(dir.path(), &wasm, &[0x73]).contains("Classic signature mismatch"));

        // A signature path that cannot be read as a file (here a directory).
        let dir = tempfile::tempdir().unwrap();
        let wasm = policy_with_signature(dir.path(), None);
        std::fs::create_dir(dir.path().join("policy.wasm.sig")).unwrap();
        assert!(message_of(dir.path(), &wasm, MESSAGE).contains("Failed to read signature file"));
    }

    /// A named pipe in place of a signature file must be refused, not read (reading blocks forever).
    #[cfg(unix)]
    #[test]
    fn a_named_pipe_signature_file_is_refused_without_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let fifo = dir.path().join("policy.wasm.sig");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(super::read_signature_file(&fifo, "signature file"));
        });
        let res = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("reading a named pipe signature blocked");
        assert!(res.unwrap_err().to_string().contains("not a regular file"));
    }

    #[cfg(unix)]
    fn mkfifo(path: &Path) {
        let c = std::ffi::CString::new(path.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
    }

    /// The single-open read: regular files pass; links, pipes, folders and oversized files are refused.
    #[test]
    fn read_regular_file_capped_checks_the_opened_handle() {
        let dir = tempfile::tempdir().unwrap();
        let ok = dir.path().join("ok");
        std::fs::write(&ok, b"hello").unwrap();
        assert_eq!(super::read_regular_file_capped(&ok, 5).unwrap(), b"hello");
        let err = super::read_regular_file_capped(&ok, 4).unwrap_err();
        assert!(err.contains("larger than 4 bytes"), "{err}");
        let err = super::read_regular_file_capped(dir.path(), 100).unwrap_err();
        assert!(err.contains("it is a folder, not a file"), "{err}");
        let err = super::read_regular_file_capped(&dir.path().join("nope"), 100).unwrap_err();
        assert!(!err.contains("os error"), "{err}");
        #[cfg(unix)]
        {
            let link = dir.path().join("link");
            std::os::unix::fs::symlink(&ok, &link).unwrap();
            let err = super::read_regular_file_capped(&link, 100).unwrap_err();
            assert!(err.contains("symbolic link"), "{err}");
            let dangling = dir.path().join("dangling");
            std::os::unix::fs::symlink(dir.path().join("nowhere"), &dangling).unwrap();
            let err = super::read_regular_file_capped(&dangling, 100).unwrap_err();
            assert!(!err.contains("os error"), "{err}");
            let fifo = dir.path().join("pipe");
            mkfifo(&fifo);
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(super::read_regular_file_capped(&fifo, 100));
            });
            let res = rx
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("reading a named pipe blocked");
            assert!(res.unwrap_err().contains("not a regular file"));
        }
    }

    #[test]
    fn post_quantum_signature_problems_are_reported_distinctly() {
        let sk = ml_dsa_key();
        let verifier = ml_dsa_verifier(&sk);

        let dir = tempfile::tempdir().unwrap();
        let wasm = pq_policy(dir.path(), MESSAGE, None);
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(msg.contains("REQUIRED but missing"), "{msg}");

        std::fs::write(dir.path().join("policy.wasm.pqs"), "***not base64***").unwrap();
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(msg.contains("Invalid PQ signature base64"), "{msg}");

        let wasm = pq_policy(dir.path(), MESSAGE, Some(&[1u8, 2, 3]));
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(msg.contains("Invalid PQ signature format"), "{msg}");

        let good = ml_dsa_sign(&sk, MESSAGE);
        let wasm = pq_policy(dir.path(), MESSAGE, Some(&good));
        verifier.verify(MESSAGE, &wasm).unwrap();
        let msg = verifier.verify(&[0x73], &wasm).unwrap_err().to_string();
        assert!(msg.contains("Post-Quantum signature mismatch"), "{msg}");

        std::fs::remove_file(dir.path().join("policy.wasm.pqs")).unwrap();
        std::fs::create_dir(dir.path().join("policy.wasm.pqs")).unwrap();
        let msg = verifier.verify(MESSAGE, &wasm).unwrap_err().to_string();
        assert!(msg.contains("Failed to read PQ signature file"), "{msg}");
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
