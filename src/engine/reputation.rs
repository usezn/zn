//! Active Defense & Reputation Module
//!
//! Tracks agent behavior over time and enforces automated defense mechanisms (bans, throttling)
//! when threat thresholds are exceeded.
//!
//! "The Immune System of the Agent Mesh"

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

const MAX_SCORE: i32 = 100;
const INITIAL_SCORE: i32 = 50;
const BAN_THRESHOLD: i32 = 0; // A score at or below 0 bans the agent
const BAN_DURATION_MINUTES: i64 = 10;
/// Most agents tracked at once. A new agent beyond this evicts the least recently updated one
/// that has no active ban; active bans are never evicted.
const MAX_TRACKED_AGENTS: usize = 10_000;
/// Longest key kept as is; a longer one is cut at a character boundary.
const MAX_KEY_BYTES: usize = 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum AgentStatus {
    Trusted,    // Score > 80
    Neutral,    // Score 20-80
    Suspicious, // Score 1-19
    Banned,     // Score <= BAN_THRESHOLD, until banned_until
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReputationScore {
    pub agent_id: String,
    pub score: i32,
    pub status: AgentStatus,
    pub total_calls: u64,
    pub blocked_calls: u64,
    pub last_violation: Option<DateTime<Utc>>,
    pub banned_until: Option<DateTime<Utc>>,
    pub violations: Vec<String>, // Log of last 5 violations
    /// Order of the last update, for eviction. Not part of the API.
    #[serde(skip)]
    last_touch: u64,
}

impl Default for ReputationScore {
    fn default() -> Self {
        Self {
            agent_id: "unknown".to_string(),
            score: INITIAL_SCORE,
            status: AgentStatus::Neutral,
            total_calls: 0,
            blocked_calls: 0,
            last_violation: None,
            banned_until: None,
            violations: Vec::new(),
            last_touch: 0,
        }
    }
}

pub struct ReputationSystem {
    // Map of AgentID -> Score
    scores: Arc<RwLock<HashMap<String, ReputationScore>>>,
    touch: AtomicU64,
}

impl ReputationSystem {
    pub fn new() -> Self {
        Self {
            scores: Arc::new(RwLock::new(HashMap::new())),
            touch: AtomicU64::new(0),
        }
    }
}

impl Default for ReputationSystem {
    fn default() -> Self {
        Self::new()
    }
}

impl ReputationSystem {
    /// The entry of an agent, created when new (evicting one when the map is full) and marked as just used.
    /// An active ban is never evicted. When every slot holds an active ban, a new agent gets no entry
    /// (`None`) and the call is refused by `check_agent_status`, so no ban is dropped to make room.
    fn entry_for<'a>(
        &self,
        scores: &'a mut HashMap<String, ReputationScore>,
        agent_id: &str,
    ) -> Option<&'a mut ReputationScore> {
        let key = bounded_key(agent_id);
        if scores.len() >= MAX_TRACKED_AGENTS && !scores.contains_key(key) {
            let now = Utc::now();
            let victim = scores
                .iter()
                .filter(|(_, v)| !v.has_active_ban(now))
                .min_by_key(|(_, v)| v.last_touch)
                .map(|(k, _)| k.clone());
            match victim {
                Some(k) => {
                    scores.remove(&k);
                }
                None => {
                    tracing::warn!(
                        "reputation table is full of active bans; a new agent is refused instead of dropping a ban"
                    );
                    return None;
                }
            }
        }
        let entry = scores
            .entry(key.to_string())
            .or_insert_with(|| ReputationScore {
                agent_id: key.to_string(),
                ..Default::default()
            });
        entry.last_touch = self.touch.fetch_add(1, Ordering::Relaxed);
        Some(entry)
    }

    /// Get current status of an agent (Auth Check)
    pub fn check_agent_status(&self, agent_id: &str) -> Result<(), String> {
        let scores = self.scores.read().unwrap();
        if let Some(entry) = scores.get(bounded_key(agent_id)) {
            if entry.status == AgentStatus::Banned {
                if let Some(ban_end) = entry.banned_until {
                    if Utc::now() < ban_end {
                        return Err(format!(
                            "This agent is blocked until {} because it triggered several security rules. Wait until then, or ask the admin to lift the block.",
                            ban_end.format("%Y-%m-%d %H:%M UTC")
                        ));
                    }
                }
            }
        } else if scores.len() >= MAX_TRACKED_AGENTS {
            // Unknown agent and no slot can be freed without dropping an active ban: fail safe.
            let now = Utc::now();
            if scores.values().all(|v| v.has_active_ban(now)) {
                return Err(
                    "zn is already blocking too many agents, so it cannot accept a new one right now. Try again later or ask the admin."
                        .to_string(),
                );
            }
        }
        Ok(())
    }

    /// Record a clean, allowed call
    pub fn record_success(&self, agent_id: &str) {
        let mut scores = self.scores.write().unwrap();
        let Some(entry) = self.entry_for(&mut scores, agent_id) else {
            return;
        };

        // Auto-unban check
        if entry.status == AgentStatus::Banned {
            if let Some(ban_end) = entry.banned_until {
                if Utc::now() > ban_end {
                    entry.status = AgentStatus::Suspicious; // Unban to suspicious
                    entry.score = 10; // Reset to low score
                    entry.banned_until = None;
                }
            }
        }

        entry.total_calls += 1;
        entry.score = (entry.score + 1).min(MAX_SCORE);
        entry.update_status();
    }

    /// Record a security violation (Block)
    pub fn record_violation(&self, agent_id: &str, reason: &str, severity: i32) {
        let mut scores = self.scores.write().unwrap();
        let Some(entry) = self.entry_for(&mut scores, agent_id) else {
            return;
        };

        entry.total_calls += 1;
        entry.blocked_calls += 1;
        entry.score -= severity;
        entry.last_violation = Some(Utc::now());

        // Keep last 5 violations
        entry.violations.push(reason.to_string());
        if entry.violations.len() > 5 {
            entry.violations.remove(0);
        }

        entry.update_status();
    }

    /// Get all scores for dashboard
    pub fn all_scores(&self) -> HashMap<String, ReputationScore> {
        self.scores.read().unwrap().clone()
    }
}

impl ReputationScore {
    fn has_active_ban(&self, now: DateTime<Utc>) -> bool {
        self.status == AgentStatus::Banned && matches!(self.banned_until, Some(end) if now < end)
    }

    fn update_status(&mut self) {
        // An active ban holds until `banned_until`, whatever the score does.
        let ban_active = self.status == AgentStatus::Banned
            && matches!(self.banned_until, Some(end) if Utc::now() < end);
        if ban_active {
            return;
        }

        if self.score <= BAN_THRESHOLD {
            // Reaching here means no ban is active: either the agent was never
            // banned or its previous ban has expired. Ban (again) with a fresh timer.
            self.status = AgentStatus::Banned;
            self.banned_until = Some(Utc::now() + Duration::minutes(BAN_DURATION_MINUTES));
        } else if self.score < 20 {
            self.status = AgentStatus::Suspicious;
        } else if self.score > 80 {
            self.status = AgentStatus::Trusted;
        } else {
            self.status = AgentStatus::Neutral;
        }
    }
}

/// The key cut at a character boundary to at most `MAX_KEY_BYTES`.
fn bounded_key(key: &str) -> &str {
    if key.len() <= MAX_KEY_BYTES {
        return key;
    }
    let mut end = MAX_KEY_BYTES;
    while !key.is_char_boundary(end) {
        end -= 1;
    }
    &key[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score_of(sys: &ReputationSystem, agent: &str) -> ReputationScore {
        sys.all_scores()
            .remove(agent)
            .expect("agent should have a score")
    }

    fn set_ban_expiry(sys: &ReputationSystem, agent: &str, when: DateTime<Utc>) {
        let mut scores = sys.scores.write().unwrap();
        scores
            .get_mut(agent)
            .expect("agent should exist")
            .banned_until = Some(when);
    }

    fn succeed_times(sys: &ReputationSystem, agent: &str, n: usize) {
        for _ in 0..n {
            sys.record_success(agent);
        }
    }

    #[test]
    fn unknown_agent_is_allowed_and_registry_starts_empty() {
        let sys = ReputationSystem::default();
        assert!(sys.check_agent_status("nobody").is_ok());
        assert!(sys.all_scores().is_empty());
    }

    #[test]
    fn first_success_creates_neutral_entry_at_initial_score() {
        let sys = ReputationSystem::new();
        sys.record_success("agent-1");
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, 51);
        assert_eq!(s.status, AgentStatus::Neutral);
        assert_eq!(s.total_calls, 1);
        assert_eq!(s.blocked_calls, 0);
        assert!(s.banned_until.is_none());
    }

    #[test]
    fn score_is_capped_at_max() {
        let sys = ReputationSystem::new();
        succeed_times(&sys, "agent-1", 80);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, MAX_SCORE);
        assert_eq!(s.status, AgentStatus::Trusted);
        assert_eq!(s.total_calls, 80);
    }

    #[test]
    fn trusted_starts_strictly_above_80() {
        let sys = ReputationSystem::new();
        succeed_times(&sys, "agent-1", 30);
        assert_eq!(score_of(&sys, "agent-1").score, 80);
        assert_eq!(score_of(&sys, "agent-1").status, AgentStatus::Neutral);
        sys.record_success("agent-1");
        assert_eq!(score_of(&sys, "agent-1").score, 81);
        assert_eq!(score_of(&sys, "agent-1").status, AgentStatus::Trusted);
    }

    #[test]
    fn suspicious_boundary_is_below_20() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "probe", 30);
        assert_eq!(score_of(&sys, "agent-1").score, 20);
        assert_eq!(score_of(&sys, "agent-1").status, AgentStatus::Neutral);
        sys.record_violation("agent-1", "probe", 1);
        assert_eq!(score_of(&sys, "agent-1").score, 19);
        assert_eq!(score_of(&sys, "agent-1").status, AgentStatus::Suspicious);
    }

    #[test]
    fn reaching_zero_bans_the_agent() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 49);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, 1);
        assert_eq!(s.status, AgentStatus::Suspicious);
        assert!(s.banned_until.is_none());

        sys.record_violation("agent-1", "x", 1);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, 0);
        assert_eq!(s.status, AgentStatus::Banned);
        assert!(s.banned_until.is_some());
        let err = sys.check_agent_status("agent-1").unwrap_err();
        assert!(
            err.contains("This agent is blocked until"),
            "unexpected message: {err}"
        );
    }

    #[test]
    fn expired_ban_is_not_enforced_by_the_auth_check() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 60);
        assert!(sys.check_agent_status("agent-1").is_err());
        set_ban_expiry(&sys, "agent-1", Utc::now() - Duration::minutes(1));
        assert!(sys.check_agent_status("agent-1").is_ok());
    }

    #[test]
    fn success_after_expired_ban_resets_to_suspicious_at_ten() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 60);
        set_ban_expiry(&sys, "agent-1", Utc::now() - Duration::minutes(1));
        sys.record_success("agent-1");
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, 11);
        assert_eq!(s.status, AgentStatus::Suspicious);
        assert!(s.banned_until.is_none());
    }

    #[test]
    fn active_ban_survives_a_success_that_raises_the_score() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 50);
        assert!(sys.check_agent_status("agent-1").is_err());
        sys.record_success("agent-1");
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.score, 1);
        assert_eq!(s.status, AgentStatus::Banned);
        assert!(sys.check_agent_status("agent-1").is_err());
    }

    #[test]
    fn violation_after_expired_ban_bans_again() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 60);
        set_ban_expiry(&sys, "agent-1", Utc::now() - Duration::minutes(1));
        assert!(sys.check_agent_status("agent-1").is_ok());
        // The score is still at or below the threshold; a new violation must ban again.
        sys.record_violation("agent-1", "again", 1);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.status, AgentStatus::Banned);
        assert!(matches!(s.banned_until, Some(end) if end > Utc::now()));
        assert!(sys.check_agent_status("agent-1").is_err());
    }

    #[test]
    fn violation_during_active_ban_does_not_extend_it() {
        let sys = ReputationSystem::new();
        sys.record_violation("agent-1", "x", 60);
        let first = score_of(&sys, "agent-1").banned_until;
        sys.record_violation("agent-1", "y", 5);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.status, AgentStatus::Banned);
        assert_eq!(s.banned_until, first);
    }

    #[test]
    fn violation_log_keeps_only_the_last_five_reasons() {
        let sys = ReputationSystem::new();
        for i in 0..7 {
            sys.record_violation("agent-1", &format!("v{i}"), 1);
        }
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.violations, vec!["v2", "v3", "v4", "v5", "v6"]);
        assert_eq!(s.blocked_calls, 7);
        assert_eq!(s.total_calls, 7);
        assert!(s.last_violation.is_some());
    }

    #[test]
    fn success_and_violation_counters_are_tracked_separately() {
        let sys = ReputationSystem::new();
        succeed_times(&sys, "agent-1", 2);
        sys.record_violation("agent-1", "x", 1);
        let s = score_of(&sys, "agent-1");
        assert_eq!(s.total_calls, 3);
        assert_eq!(s.blocked_calls, 1);
        assert_eq!(s.violations.len(), 1);
    }

    #[test]
    fn agents_are_scored_independently() {
        let sys = ReputationSystem::new();
        sys.record_violation("bad", "x", 60);
        sys.record_success("good");
        assert!(sys.check_agent_status("bad").is_err());
        assert!(sys.check_agent_status("good").is_ok());
        assert_eq!(score_of(&sys, "good").score, 51);
    }

    #[test]
    fn all_scores_returns_a_snapshot() {
        let sys = ReputationSystem::new();
        sys.record_success("agent-1");
        let mut snapshot = sys.all_scores();
        snapshot.get_mut("agent-1").unwrap().score = 999;
        assert_eq!(score_of(&sys, "agent-1").score, 51);
        assert!(sys.all_scores().contains_key("agent-1"));
    }

    #[test]
    fn tracked_agents_are_capped_and_the_least_recent_goes_first() {
        let sys = ReputationSystem::default();
        for i in 0..(MAX_TRACKED_AGENTS + 100) {
            sys.record_success(&format!("ns\u{1f}agent-{i}"));
        }
        let scores = sys.all_scores();
        assert_eq!(scores.len(), MAX_TRACKED_AGENTS);
        assert!(!scores.contains_key("ns\u{1f}agent-0"));
        assert!(scores.contains_key(&format!("ns\u{1f}agent-{}", MAX_TRACKED_AGENTS + 99)));
    }

    #[test]
    fn an_active_ban_outlives_neutral_agents_when_the_map_is_full() {
        let sys = ReputationSystem::default();
        sys.record_violation("bad", "x", 100);
        assert!(sys.check_agent_status("bad").is_err());
        for i in 0..(MAX_TRACKED_AGENTS * 2) {
            sys.record_success(&format!("agent-{i}"));
        }
        assert!(sys.check_agent_status("bad").is_err());
        assert_eq!(sys.all_scores().len(), MAX_TRACKED_AGENTS);
    }

    #[test]
    fn an_overlong_key_is_cut_at_a_character_boundary() {
        let sys = ReputationSystem::default();
        let key = "é".repeat(5_000);
        sys.record_success(&key);
        let scores = sys.all_scores();
        assert!(scores.keys().all(|k| k.len() <= MAX_KEY_BYTES));
        sys.record_violation(&key, "x", 100);
        assert!(sys.check_agent_status(&key).is_err());
    }

    #[test]
    fn a_full_table_of_active_bans_keeps_every_ban_and_refuses_new_agents() {
        let sys = ReputationSystem::default();
        for i in 0..MAX_TRACKED_AGENTS {
            sys.record_violation(&format!("bad-{i}"), "x", 100);
        }
        assert_eq!(sys.all_scores().len(), MAX_TRACKED_AGENTS);
        assert!(sys.check_agent_status("newcomer").is_err());
        sys.record_success("newcomer");
        sys.record_violation("newcomer", "x", 1);
        let scores = sys.all_scores();
        assert_eq!(scores.len(), MAX_TRACKED_AGENTS);
        assert!(!scores.contains_key("newcomer"));
        // The oldest ban is still enforced.
        assert!(sys.check_agent_status("bad-0").is_err());
        assert!(sys
            .check_agent_status(&format!("bad-{}", MAX_TRACKED_AGENTS - 1))
            .is_err());
    }

    #[test]
    fn a_new_agent_is_allowed_once_a_ban_in_a_full_table_expires() {
        let sys = ReputationSystem::default();
        for i in 0..MAX_TRACKED_AGENTS {
            sys.record_violation(&format!("bad-{i}"), "x", 100);
        }
        set_ban_expiry(&sys, "bad-5", Utc::now() - Duration::minutes(1));
        assert!(sys.check_agent_status("newcomer").is_ok());
        sys.record_success("newcomer");
        let scores = sys.all_scores();
        assert!(scores.contains_key("newcomer"));
        assert!(!scores.contains_key("bad-5"));
        assert!(sys.check_agent_status("bad-0").is_err());
    }
}
