use crate::config::LoopBreakerConfig;
use dashmap::mapref::one::RefMut;
use dashmap::DashMap;
use sha2::{Digest, Sha256};
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Default for `loop_breaker.max_tracked_agents`: most agents tracked at once. Agents whose window
/// has expired are dropped first; when every slot is still live, the agent idle for the longest is
/// dropped, so a flood of made-up agent ids never locks a real agent out.
#[cfg(test)]
const MAX_TRACKED_AGENTS: usize = 4096;
/// Default for `loop_breaker.max_distinct_calls_per_agent`: most calls kept per agent inside the
/// window. Never below `max_repeats + 1`. When an agent would exceed it, the call is refused rather
/// than forgetting a call still in the window.
#[cfg(test)]
const MAX_ACTIONS_PER_AGENT: usize = 256;
/// Longest tool name shown in an error message.
const MAX_TOOL_NAME_SHOWN: usize = 128;
/// Idle agents are swept out of the map once every this many calls.
const SWEEP_EVERY_CALLS: u64 = 1024;

/// Fixed-size identity of an agent: SHA-256 of its full key, so a long ID costs no memory and two
/// distinct IDs never share a history.
type AgentKey = [u8; 32];

#[derive(Default)]
struct AgentHistory {
    /// (tool hash, arguments hash) -> times of the calls still inside the window, oldest first.
    /// The tool name and the arguments are kept as keyed hashes, so their length never costs memory.
    actions: HashMap<(u64, u64), Vec<Instant>>,
    /// Time of the latest recorded call, for idle eviction.
    last_seen: Option<Instant>,
}

impl AgentHistory {
    fn expire(&mut self, now: Instant, window: Duration) {
        self.actions.retain(|_, times| {
            times.retain(|t| now.duration_since(*t) <= window);
            !times.is_empty()
        });
    }

    fn total_entries(&self) -> usize {
        self.actions.values().map(Vec::len).sum()
    }
}

#[cfg(test)]
type TestHook = Box<dyn FnOnce(&LoopBreaker) + Send>;

/// Recursive Loop Breaker Engine
pub struct LoopBreaker {
    /// History per agent: hash of the agent key -> calls still inside the window
    history: DashMap<AgentKey, AgentHistory>,
    config: LoopBreakerConfig,
    /// Random per-instance keys, so a caller cannot craft two tool calls that share a hash.
    hasher: RandomState,
    calls: AtomicU64,
    /// Serialises admission of new agents. Every insertion of a key happens in `admit`, under this
    /// mutex, right after the capacity check, so the map can never grow past `max_tracked_agents`.
    admission: Mutex<()>,
    /// Test-only hook run once, just before the agent lookup, to interleave a sweep and other agents.
    #[cfg(test)]
    before_lookup: Mutex<Option<TestHook>>,
}

impl LoopBreaker {
    pub fn new(config: LoopBreakerConfig) -> Self {
        Self {
            history: DashMap::new(),
            config,
            hasher: RandomState::new(),
            calls: AtomicU64::new(0),
            admission: Mutex::new(()),
            #[cfg(test)]
            before_lookup: Mutex::new(None),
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
        let key = agent_key(agent_id);

        if self.calls.fetch_add(1, Ordering::Relaxed) % SWEEP_EVERY_CALLS == SWEEP_EVERY_CALLS - 1 {
            self.sweep_idle(now, window);
        }
        #[cfg(test)]
        {
            let hook = self.before_lookup.lock().unwrap().take();
            if let Some(hook) = hook {
                hook(self);
            }
        }

        // An existing agent is reached through a guard that cannot create the key, and the guard keeps
        // a concurrent sweep from removing the entry while it is used. A missing agent goes through
        // `admit`, the only place that inserts a key.
        let max_entries = self
            .config
            .max_distinct_calls_per_agent
            .max(self.config.max_repeats.saturating_add(1));
        let mut agent_history = match self.history.get_mut(&key) {
            Some(guard) => guard,
            None => self.admit(key, now, window)?,
        };

        // Cleanup calls that left the window
        agent_history.expire(now, window);

        // Count repeats
        let repeats = agent_history
            .actions
            .get(&(tool_hash, hash))
            .map_or(0, Vec::len);

        if repeats >= self.config.max_repeats {
            return Err(format!(
                "Recursive loop detected: Tool '{}' called {} times with identical arguments in {}s",
                shown_tool_name(tool_name),
                repeats + 1,
                self.config.window_seconds
            ));
        }

        // Fail safe: never forget a call that is still inside the window to make room.
        if agent_history.total_entries() >= max_entries {
            return Err(format!(
                "Recursive loop protection: this call was NOT executed. This agent already made {max_entries} distinct calls in the last {}s, which is the limit (loop_breaker.max_distinct_calls_per_agent). Wait for older calls to leave the window, or raise the limit in the zn configuration if this volume is legitimate.",
                self.config.window_seconds
            ));
        }

        agent_history
            .actions
            .entry((tool_hash, hash))
            .or_default()
            .push(now);
        agent_history.last_seen = Some(now);

        Ok(())
    }

    /// Admit a new agent: check the capacity and insert under the admission mutex. Insertions only
    /// happen here, so the length cannot grow between the check and the insert; sweeps only remove.
    fn admit(
        &self,
        key: AgentKey,
        now: Instant,
        window: Duration,
    ) -> std::result::Result<RefMut<'_, AgentKey, AgentHistory>, String> {
        let _admit = self.admission.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = self.history.get_mut(&key) {
            return Ok(existing);
        }
        if self.history.len() >= self.max_tracked_agents() {
            self.make_room(now, window);
        }
        let mut slot = self.history.entry(key).or_default();
        // `last_seen` keeps a concurrent sweep from dropping the slot before the call is recorded.
        slot.last_seen = Some(now);
        Ok(slot)
    }

    /// Drop every agent whose last action is outside the window.
    fn sweep_idle(&self, now: Instant, window: Duration) {
        self.history
            .retain(|_, h| h.last_seen.is_some_and(|t| now.duration_since(t) <= window));
    }

    /// Free a slot for a new agent: first drop agents whose window has expired, then, if every slot
    /// is still live, the agent idle for the longest. The agent id is a label the client chooses, so
    /// refusing new ids at the cap would let made-up ids lock real agents out. Called under the
    /// admission mutex, so only one slot is freed per admitted agent.
    fn make_room(&self, now: Instant, window: Duration) {
        let cap = self.max_tracked_agents();
        self.sweep_idle(now, window);
        while self.history.len() >= cap {
            let oldest = self
                .history
                .iter()
                .min_by_key(|e| e.value().last_seen)
                .map(|e| *e.key());
            match oldest {
                Some(k) => {
                    self.history.remove(&k);
                }
                None => break,
            }
        }
    }

    fn max_tracked_agents(&self) -> usize {
        self.config.max_tracked_agents.max(1)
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

/// SHA-256 of the whole agent key (namespace included).
fn agent_key(agent_id: &str) -> AgentKey {
    Sha256::digest(agent_id.as_bytes()).into()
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
            ..LoopBreakerConfig::default()
        })
    }

    fn age_agent(lb: &LoopBreaker, agent: &str, old: Instant) {
        if let Some(mut history) = lb.history.get_mut(&agent_key(agent)) {
            for times in history.actions.values_mut() {
                for t in times.iter_mut() {
                    *t = old;
                }
            }
            history.last_seen = Some(old);
        }
    }

    #[test]
    fn concurrent_new_agents_never_exceed_the_cap() {
        use std::sync::{Arc, Barrier};
        const THREADS: usize = 64;
        for round in 0..200 {
            let lb = Arc::new(breaker(true, 3));
            for i in 0..(MAX_TRACKED_AGENTS - 1) {
                lb.check_and_record(&format!("seed-{i}"), "shell", "{}")
                    .unwrap();
            }
            let barrier = Arc::new(Barrier::new(THREADS));
            let handles: Vec<_> = (0..THREADS)
                .map(|t| {
                    let lb = Arc::clone(&lb);
                    let barrier = Arc::clone(&barrier);
                    std::thread::spawn(move || {
                        barrier.wait();
                        lb.check_and_record(&format!("new-{round}-{t}"), "shell", "{}")
                            .is_ok()
                    })
                })
                .collect();
            let admitted = handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .filter(|ok| *ok)
                .count();
            assert_eq!(
                admitted, THREADS,
                "round {round}: the oldest agents make room"
            );
            assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS, "round {round}");
        }
    }

    #[test]
    fn expired_agent_swept_and_slot_refilled_before_the_call_is_refused_at_the_cap() {
        let lb = breaker(true, 3);
        assert!(lb.check_and_record("victim", "shell", "{}").is_ok());
        for i in 0..(MAX_TRACKED_AGENTS - 1) {
            assert!(lb
                .check_and_record(&format!("agent-{i}"), "shell", "{}")
                .is_ok());
        }
        assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS);
        let old = Instant::now()
            .checked_sub(Duration::from_secs(120))
            .expect("instant should support a 120 s offset");
        age_agent(&lb, "victim", old);

        // Between the call starting and its agent lookup: sweep the expired key, then let a new
        // agent take the freed slot.
        *lb.before_lookup.lock().unwrap() = Some(Box::new(|lb: &LoopBreaker| {
            lb.sweep_idle(Instant::now(), Duration::from_secs(60));
            assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS - 1);
            assert!(lb.check_and_record("newcomer", "shell", "{}").is_ok());
        }));
        // The map is full again, so the agent idle for the longest makes room for the victim.
        assert!(lb.check_and_record("victim", "shell", "{}").is_ok());
        assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS);
        assert!(lb.history.contains_key(&agent_key("newcomer")));
        assert!(lb.history.contains_key(&agent_key("victim")));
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
        assert_eq!(
            lb.history
                .get(&agent_key("agent-1"))
                .map(|h| h.total_entries()),
            Some(2)
        );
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
        age_agent(&lb, "agent-1", old);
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
    }

    #[test]
    fn distinct_calls_per_agent_are_capped_and_never_forgotten_inside_the_window() {
        let lb = breaker(true, 3);
        for i in 0..MAX_ACTIONS_PER_AGENT {
            let args = format!("{{\"n\":{i}}}");
            assert!(lb.check_and_record("agent-1", "shell", &args).is_ok());
        }
        // The cap is reached: a new distinct call is refused, nothing is dropped.
        assert!(lb
            .check_and_record("agent-1", "shell", "{\"n\":-1}")
            .is_err());
        assert_eq!(
            lb.history
                .get(&agent_key("agent-1"))
                .map(|h| h.total_entries()),
            Some(MAX_ACTIONS_PER_AGENT)
        );
    }

    #[test]
    fn repeats_are_still_counted_after_many_distinct_calls_in_the_window() {
        let lb = breaker(true, 3);
        for _ in 0..3 {
            assert!(lb.check_and_record("a", "shell", "{}").is_ok());
        }
        // Many distinct calls in between: the original must never be forgotten.
        for i in 0..(MAX_ACTIONS_PER_AGENT * 2) {
            let args = format!("{{\"n\":{i}}}");
            let _ = lb.check_and_record("a", "read", &args);
        }
        assert!(lb.check_and_record("a", "shell", "{}").is_err());
    }

    #[test]
    fn made_up_agent_ids_cannot_lock_out_a_real_agent() {
        let lb = breaker(true, 3);
        for i in 0..(MAX_TRACKED_AGENTS * 2) {
            assert!(lb
                .check_and_record(&format!("fake-{i}"), "shell", "{}")
                .is_ok());
        }
        assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS);
        // A real agent arriving after the flood is admitted and its loop is still caught.
        for _ in 0..3 {
            assert!(lb.check_and_record("real", "shell", "{}").is_ok());
        }
        assert!(lb.check_and_record("real", "shell", "{}").is_err());
        assert_eq!(lb.history.len(), MAX_TRACKED_AGENTS);
        // The oldest fake ids were the ones dropped, not the recent ones.
        assert!(!lb.history.contains_key(&agent_key("fake-0")));
    }

    #[test]
    fn configured_agent_table_size_is_honoured() {
        let lb = LoopBreaker::new(LoopBreakerConfig {
            max_tracked_agents: 8,
            ..LoopBreakerConfig::default()
        });
        for i in 0..100 {
            assert!(lb
                .check_and_record(&format!("a-{i}"), "shell", "{}")
                .is_ok());
        }
        assert_eq!(lb.history.len(), 8);
        assert!(lb.history.contains_key(&agent_key("a-99")));
    }

    #[test]
    fn configured_distinct_call_cap_blocks_with_a_clear_message() {
        let lb = LoopBreaker::new(LoopBreakerConfig {
            max_distinct_calls_per_agent: 10,
            ..LoopBreakerConfig::default()
        });
        for i in 0..10 {
            let args = format!("{{\"n\":{i}}}");
            assert!(lb.check_and_record("agent-1", "shell", &args).is_ok());
        }
        let err = lb
            .check_and_record("agent-1", "shell", "{\"n\":99}")
            .unwrap_err();
        assert!(err.contains("NOT executed"), "{err}");
        assert!(err.contains("10 distinct calls"), "{err}");
        assert!(
            err.contains("loop_breaker.max_distinct_calls_per_agent"),
            "{err}"
        );
        assert!(err.contains("60s"), "{err}");
    }

    #[test]
    fn higher_configured_distinct_call_cap_lets_more_calls_through() {
        let lb = LoopBreaker::new(LoopBreakerConfig {
            max_distinct_calls_per_agent: 1000,
            ..LoopBreakerConfig::default()
        });
        for i in 0..(MAX_ACTIONS_PER_AGENT + 100) {
            let args = format!("{{\"n\":{i}}}");
            assert!(lb.check_and_record("agent-1", "shell", &args).is_ok());
        }
    }

    #[test]
    fn default_caps_are_unchanged() {
        let c = LoopBreakerConfig::default();
        assert_eq!(c.max_distinct_calls_per_agent, MAX_ACTIONS_PER_AGENT);
        assert_eq!(c.max_tracked_agents, MAX_TRACKED_AGENTS);
        assert_eq!(
            (c.max_distinct_calls_per_agent, c.max_tracked_agents),
            (256, 4096)
        );
        let parsed: LoopBreakerConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed.max_distinct_calls_per_agent, 256);
        assert_eq!(parsed.max_tracked_agents, 4096);
    }

    #[test]
    fn idle_agents_are_swept_out() {
        let lb = breaker(true, 3);
        assert!(lb.check_and_record("idle", "shell", "{}").is_ok());
        let old = Instant::now()
            .checked_sub(Duration::from_secs(120))
            .expect("instant should support a 120 s offset");
        age_agent(&lb, "idle", old);
        for i in 0..SWEEP_EVERY_CALLS {
            let _ = lb.check_and_record("busy", "shell", &format!("{{\"n\":{i}}}"));
        }
        assert!(!lb.history.contains_key(&agent_key("idle")));
        assert!(lb.history.contains_key(&agent_key("busy")));
    }

    #[test]
    fn an_overlong_agent_id_still_detects_loops_and_costs_fixed_memory() {
        let lb = breaker(true, 1);
        let id = "é".repeat(10_000);
        assert!(lb.check_and_record(&id, "shell", "{}").is_ok());
        assert!(lb.check_and_record(&id, "shell", "{}").is_err());
        assert_eq!(lb.history.len(), 1);
    }

    #[test]
    fn long_ids_sharing_the_first_bytes_keep_separate_histories() {
        let lb = breaker(true, 1);
        let prefix = "a".repeat(1_000);
        let first = format!("{prefix}-one");
        let second = format!("{prefix}-two");
        assert!(lb.check_and_record(&first, "shell", "{}").is_ok());
        assert!(lb.check_and_record(&second, "shell", "{}").is_ok());
        assert_eq!(lb.history.len(), 2);
        assert!(lb.check_and_record(&first, "shell", "{}").is_err());
        assert!(lb.check_and_record(&second, "shell", "{}").is_err());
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
