use crate::config::LoopBreakerConfig;
use dashmap::DashMap;
use std::collections::hash_map::RandomState;
use std::collections::VecDeque;
use std::hash::BuildHasher;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// Most agents tracked at once. A new agent beyond this evicts the one that has been idle the longest.
const MAX_TRACKED_AGENTS: usize = 4096;
/// Most actions kept per agent (a ring buffer: the oldest is dropped first). Never below `max_repeats + 1`.
const MIN_HISTORY_PER_AGENT: usize = 256;
/// Longest agent key kept as is; a longer one is cut at a character boundary.
const MAX_AGENT_KEY_BYTES: usize = 256;
/// Longest tool name shown in an error message.
const MAX_TOOL_NAME_SHOWN: usize = 128;
/// Idle agents are swept out of the map once every this many calls.
const SWEEP_EVERY_CALLS: u64 = 1024;

/// Entry in the action history. The tool name is kept as a keyed hash, so its length never costs memory.
struct ActionEntry {
    tool_hash: u64,
    arguments_hash: u64,
    timestamp: Instant,
}

/// Recursive Loop Breaker Engine
pub struct LoopBreaker {
    /// History per agent: agent_id -> VecDeque of recent actions
    history: DashMap<String, VecDeque<ActionEntry>>,
    config: LoopBreakerConfig,
    /// Random per-instance keys, so a caller cannot craft two tool calls that share a hash.
    hasher: RandomState,
    calls: AtomicU64,
}

impl LoopBreaker {
    pub fn new(config: LoopBreakerConfig) -> Self {
        Self {
            history: DashMap::new(),
            config,
            hasher: RandomState::new(),
            calls: AtomicU64::new(0),
        }
    }

    /// Check if a tool call is part of an infinite loop
    pub fn check_and_record(
        &self,
        agent_id: &str,
        tool_name: &str,
        arguments: &str,
    ) -> std::result::Result<(), String> {
        if !self.config.enabled {
            return Ok(());
        }

        let normalized_args = self.normalize_arguments(arguments);
        let hash = self.compute_hash(&normalized_args);
        let tool_hash = self.compute_hash(tool_name);
        let now = Instant::now();
        let window = Duration::from_secs(self.config.window_seconds);
        let key = bounded_key(agent_id);

        if self.calls.fetch_add(1, Ordering::Relaxed) % SWEEP_EVERY_CALLS == SWEEP_EVERY_CALLS - 1 {
            self.sweep_idle(now, window);
        }
        if self.history.len() >= MAX_TRACKED_AGENTS && !self.history.contains_key(key) {
            self.make_room(now, window);
        }

        let max_len = MIN_HISTORY_PER_AGENT.max(self.config.max_repeats.saturating_add(1));
        let mut agent_history = self.history.entry(key.to_string()).or_default();

        // Cleanup old entries
        while agent_history
            .front()
            .is_some_and(|e| now.duration_since(e.timestamp) > window)
        {
            agent_history.pop_front();
        }

        // Count repeats
        let repeats = agent_history
            .iter()
            .filter(|e| e.tool_hash == tool_hash && e.arguments_hash == hash)
            .count();

        if repeats >= self.config.max_repeats {
            return Err(format!(
                "Recursive loop detected: Tool '{}' called {} times with identical arguments in {}s",
                shown_tool_name(tool_name),
                repeats + 1,
                self.config.window_seconds
            ));
        }

        // Record current action, keeping the history bounded
        while agent_history.len() >= max_len {
            agent_history.pop_front();
        }
        agent_history.push_back(ActionEntry {
            tool_hash,
            arguments_hash: hash,
            timestamp: now,
        });

        Ok(())
    }

    /// Drop every agent whose last action is outside the window.
    fn sweep_idle(&self, now: Instant, window: Duration) {
        self.history.retain(|_, h| {
            h.back()
                .is_some_and(|e| now.duration_since(e.timestamp) <= window)
        });
    }

    /// Free a slot for a new agent: idle agents first, then the one idle the longest.
    fn make_room(&self, now: Instant, window: Duration) {
        self.sweep_idle(now, window);
        if self.history.len() < MAX_TRACKED_AGENTS {
            return;
        }
        let oldest = self
            .history
            .iter()
            .filter_map(|r| r.value().back().map(|e| (e.timestamp, r.key().clone())))
            .min()
            .map(|(_, k)| k);
        if let Some(k) = oldest {
            self.history.remove(&k);
        }
    }

    fn compute_hash(&self, text: &str) -> u64 {
        self.hasher.hash_one(text)
    }

    /// Normalize JSON strings to a canonical representation to prevent bypasses
    fn normalize_arguments(&self, arguments: &str) -> String {
        match serde_json::from_str::<serde_json::Value>(arguments) {
            Ok(v) => v.to_string(), // serde_json::to_string() produces a compact, sorted key-order JSON
            Err(_) => arguments.to_string(), // Fallback for non-JSON content
        }
    }
}

/// The agent key cut at a character boundary to at most `MAX_AGENT_KEY_BYTES`.
fn bounded_key(agent_id: &str) -> &str {
    if agent_id.len() <= MAX_AGENT_KEY_BYTES {
        return agent_id;
    }
    let mut end = MAX_AGENT_KEY_BYTES;
    while !agent_id.is_char_boundary(end) {
        end -= 1;
    }
    &agent_id[..end]
}

/// The tool name as shown in an error: whole when short, cut with an ellipsis when long.
fn shown_tool_name(tool_name: &str) -> String {
    if tool_name.chars().count() <= MAX_TOOL_NAME_SHOWN {
        return tool_name.to_string();
    }
    let cut: String = tool_name.chars().take(MAX_TOOL_NAME_SHOWN).collect();
    format!("{cut}...")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn breaker(enabled: bool, max_repeats: usize) -> LoopBreaker {
        LoopBreaker::new(LoopBreakerConfig {
            enabled,
            max_repeats,
            window_seconds: 60,
        })
    }

    #[test]
    fn disabled_breaker_allows_everything_and_records_nothing() {
        let lb = breaker(false, 1);
        for _ in 0..10 {
            assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        }
        assert!(lb.history.is_empty());
    }

    #[test]
    fn default_limit_allows_three_calls_and_blocks_the_fourth() {
        let lb = LoopBreaker::new(LoopBreakerConfig::default());
        for call in 1..=3 {
            assert!(
                lb.check_and_record("agent-1", "shell", "{}").is_ok(),
                "call {call} should pass"
            );
        }
        let err = lb.check_and_record("agent-1", "shell", "{}").unwrap_err();
        assert_eq!(
            err,
            "Recursive loop detected: Tool 'shell' called 4 times with identical arguments in 60s"
        );
    }

    #[test]
    fn blocked_calls_are_not_recorded_so_the_loop_stays_blocked() {
        let lb = breaker(true, 2);
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_err());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_err());
        assert_eq!(lb.history.get("agent-1").map(|h| h.len()), Some(2));
    }

    #[test]
    fn limit_of_one_blocks_the_second_identical_call() {
        let lb = breaker(true, 1);
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_err());
    }

    #[test]
    fn distinct_arguments_do_not_count_as_repeats() {
        let lb = breaker(true, 2);
        for i in 0..20 {
            let args = format!("{{\"n\":{i}}}");
            assert!(lb.check_and_record("agent-1", "shell", &args).is_ok());
        }
    }

    #[test]
    fn same_arguments_on_different_tools_do_not_count_as_repeats() {
        let lb = breaker(true, 1);
        for tool in ["read", "write", "delete"] {
            assert!(lb.check_and_record("agent-1", tool, "{}").is_ok());
        }
    }

    #[test]
    fn agents_have_independent_histories() {
        let lb = breaker(true, 1);
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-2", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_err());
        assert!(lb.check_and_record("agent-2", "shell", "{}").is_err());
    }

    #[test]
    fn json_key_order_and_whitespace_are_normalized() {
        let lb = breaker(true, 2);
        assert!(lb
            .check_and_record("agent-1", "shell", r#"{"a":1,"b":2}"#)
            .is_ok());
        assert!(lb
            .check_and_record("agent-1", "shell", r#"{"b": 2, "a": 1}"#)
            .is_ok());
        assert!(lb
            .check_and_record("agent-1", "shell", "{ \"a\" : 1 ,\n \"b\" : 2 }")
            .is_err());
    }

    #[test]
    fn non_json_arguments_are_compared_byte_for_byte() {
        let lb = breaker(true, 1);
        assert!(lb.check_and_record("agent-1", "shell", "run  now").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "run now").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "run now").is_err());
    }

    #[test]
    fn entries_older_than_the_window_are_dropped() {
        let lb = breaker(true, 1);
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_err());

        // Age the recorded entry well past the 60 s window.
        let old = Instant::now()
            .checked_sub(Duration::from_secs(120))
            .expect("instant should support a 120 s offset");
        if let Some(mut history) = lb.history.get_mut("agent-1") {
            for entry in history.iter_mut() {
                entry.timestamp = old;
            }
        }
        assert!(lb.check_and_record("agent-1", "shell", "{}").is_ok());
    }

    #[test]
    fn a_huge_tool_name_is_not_stored_and_is_cut_in_the_error() {
        let lb = breaker(true, 1);
        let name = "t".repeat(1_000_000);
        assert!(lb.check_and_record("agent-1", &name, "{}").is_ok());
        let err = lb.check_and_record("agent-1", &name, "{}").unwrap_err();
        assert!(err.len() < 400, "error was {} bytes", err.len());
        assert!(err.contains("..."));
        assert_eq!(
            std::mem::size_of::<ActionEntry>(),
            std::mem::size_of::<(u64, u64, Instant)>()
        );
    }

    #[test]
    fn history_per_agent_is_a_ring_buffer() {
        let lb = breaker(true, 3);
        for i in 0..(MIN_HISTORY_PER_AGENT * 3) {
            let args = format!("{{\"n\":{i}}}");
            assert!(lb.check_and_record("agent-1", "shell", &args).is_ok());
        }
        assert_eq!(
            lb.history.get("agent-1").map(|h| h.len()),
            Some(MIN_HISTORY_PER_AGENT)
        );
    }

    #[test]
    fn the_number_of_tracked_agents_is_capped_and_the_oldest_idle_is_evicted() {
        let lb = breaker(true, 3);
        for i in 0..(MAX_TRACKED_AGENTS + 500) {
            assert!(lb
                .check_and_record(&format!("agent-{i}"), "shell", "{}")
                .is_ok());
        }
        assert!(lb.history.len() <= MAX_TRACKED_AGENTS);
        assert!(!lb.history.contains_key("agent-0"));
        let last = format!("agent-{}", MAX_TRACKED_AGENTS + 499);
        assert!(lb.history.contains_key(last.as_str()));
    }

    #[test]
    fn idle_agents_are_swept_out() {
        let lb = breaker(true, 3);
        assert!(lb.check_and_record("idle", "shell", "{}").is_ok());
        let old = Instant::now()
            .checked_sub(Duration::from_secs(120))
            .expect("instant should support a 120 s offset");
        if let Some(mut history) = lb.history.get_mut("idle") {
            for entry in history.iter_mut() {
                entry.timestamp = old;
            }
        }
        for i in 0..SWEEP_EVERY_CALLS {
            let _ = lb.check_and_record("busy", "shell", &format!("{{\"n\":{i}}}"));
        }
        assert!(!lb.history.contains_key("idle"));
        assert!(lb.history.contains_key("busy"));
    }

    #[test]
    fn an_overlong_agent_id_is_cut_and_still_detects_loops() {
        let lb = breaker(true, 1);
        let id = "é".repeat(10_000);
        assert!(lb.check_and_record(&id, "shell", "{}").is_ok());
        assert!(lb.check_and_record(&id, "shell", "{}").is_err());
        assert!(lb
            .history
            .iter()
            .all(|r| r.key().len() <= MAX_AGENT_KEY_BYTES));
    }

    #[test]
    fn loop_detection_survives_interleaved_other_calls() {
        let lb = breaker(true, 3);
        for i in 0..3 {
            assert!(lb.check_and_record("a", "shell", "{}").is_ok());
            assert!(lb
                .check_and_record("a", "read", &format!("{{\"n\":{i}}}"))
                .is_ok());
        }
        assert!(lb.check_and_record("a", "shell", "{}").is_err());
    }
}
