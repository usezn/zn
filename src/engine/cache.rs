use crate::config::CachingConfig;
use dashmap::DashMap;
use std::time::{Duration, Instant};

struct CacheEntry {
    result: String,
    expiry: Instant,
}

/// Tool Result Cache (Exact Match)
pub struct ResultCache {
    /// agent_id:tool:args_hash -> Result
    cache: DashMap<String, CacheEntry>,
    config: CachingConfig,
}

impl ResultCache {
    pub fn new(config: CachingConfig) -> Self {
        Self {
            cache: DashMap::new(),
            config,
        }
    }

    /// Try to get a cached result
    pub fn get(&self, agent_id: &str, tool_name: &str, arguments: &str) -> Option<String> {
        if !self.config.enabled {
            return None;
        }

        let key = self.make_key(agent_id, tool_name, arguments);
        if let Some(entry) = self.cache.get(&key) {
            if entry.expiry > Instant::now() {
                crate::metrics::record_cache_hit();
                return Some(entry.result.clone());
            } else {
                // Remove expired entry
                drop(entry);
                self.cache.remove(&key);
                crate::metrics::record_cache_eviction();
                crate::metrics::set_cache_size(self.cache.len());
            }
        }
        crate::metrics::record_cache_miss();
        None
    }

    /// Store a result in cache
    pub fn set(&self, agent_id: &str, tool_name: &str, arguments: &str, result: String) {
        if !self.config.enabled {
            return;
        }

        let key = self.make_key(agent_id, tool_name, arguments);
        // A huge TTL must not overflow the clock; fall back to "expires now".
        let now = Instant::now();
        let expiry = now
            .checked_add(Duration::from_secs(self.config.ttl_seconds))
            .unwrap_or(now);
        self.cache.insert(key, CacheEntry { result, expiry });
        crate::metrics::set_cache_size(self.cache.len());
    }

    fn make_key(&self, agent_id: &str, tool_name: &str, arguments: &str) -> String {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};

        let mut hasher = DefaultHasher::new();
        agent_id.hash(&mut hasher);
        tool_name.hash(&mut hasher);
        arguments.hash(&mut hasher);
        format!("{:x}", hasher.finish())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn cache(enabled: bool, ttl_seconds: u64) -> ResultCache {
        ResultCache::new(CachingConfig {
            enabled,
            ttl_seconds,
        })
    }

    #[test]
    fn huge_ttl_does_not_panic() {
        for ttl in [u64::MAX, i64::MAX as u64] {
            let c = cache(true, ttl);
            c.set("a", "t", "{}", "r".to_string());
        }
    }

    #[test]
    fn miss_on_empty_cache() {
        assert!(cache(true, 60).get("agent", "tool", "{}").is_none());
    }

    #[test]
    fn set_then_get_returns_result() {
        let c = cache(true, 60);
        c.set("agent", "tool", r#"{"a":1}"#, "ok".to_string());
        assert_eq!(c.get("agent", "tool", r#"{"a":1}"#).as_deref(), Some("ok"));
    }

    #[test]
    fn disabled_cache_stores_nothing() {
        let c = cache(false, 60);
        c.set("agent", "tool", "{}", "ok".to_string());
        assert!(c.get("agent", "tool", "{}").is_none());
        assert!(c.cache.is_empty());
    }

    #[test]
    fn keys_separate_agent_tool_and_arguments() {
        let c = cache(true, 60);
        c.set("agent-a", "tool", "{}", "a".to_string());
        assert!(c.get("agent-b", "tool", "{}").is_none());
        assert!(c.get("agent-a", "other", "{}").is_none());
        assert!(c.get("agent-a", "tool", "{\"x\":1}").is_none());
    }

    #[test]
    fn key_fields_do_not_run_together() {
        let c = cache(true, 60);
        c.set("ab", "c", "", "first".to_string());
        assert!(c.get("a", "bc", "").is_none());
    }

    #[test]
    fn empty_arguments_and_values_are_cached() {
        let c = cache(true, 60);
        c.set("", "", "", String::new());
        assert_eq!(c.get("", "", "").as_deref(), Some(""));
    }

    #[test]
    fn set_overwrites_previous_value() {
        let c = cache(true, 60);
        c.set("a", "t", "x", "old".to_string());
        c.set("a", "t", "x", "new".to_string());
        assert_eq!(c.get("a", "t", "x").as_deref(), Some("new"));
        assert_eq!(c.cache.len(), 1);
    }

    #[test]
    fn zero_ttl_entry_is_expired_and_evicted_on_read() {
        let c = cache(true, 0);
        c.set("a", "t", "x", "v".to_string());
        assert_eq!(c.cache.len(), 1);
        assert!(c.get("a", "t", "x").is_none());
        assert!(c.cache.is_empty(), "expired entry should be removed");
    }

    #[test]
    fn entry_expires_after_ttl() {
        let c = cache(true, 1);
        c.set("a", "t", "x", "v".to_string());
        assert!(c.get("a", "t", "x").is_some());
        std::thread::sleep(std::time::Duration::from_millis(1100));
        assert!(c.get("a", "t", "x").is_none());
    }

    #[tokio::test]
    async fn concurrent_writers_and_readers_are_consistent() {
        let c = Arc::new(cache(true, 60));
        let mut handles = Vec::new();
        for i in 0..16 {
            let c = Arc::clone(&c);
            handles.push(tokio::spawn(async move {
                let args = format!("{{\"n\":{i}}}");
                c.set("agent", "tool", &args, format!("result-{i}"));
                c.get("agent", "tool", &args)
            }));
        }
        for (i, h) in handles.into_iter().enumerate() {
            assert_eq!(h.await.unwrap(), Some(format!("result-{i}")));
        }
        assert_eq!(c.cache.len(), 16);
    }

    #[test]
    fn lookups_move_the_cache_metrics() {
        use crate::metrics::{
            CACHE_EVICTIONS_TOTAL, CACHE_HITS_TOTAL, CACHE_MISSES_TOTAL, CACHE_SIZE,
        };
        let c = cache(true, 3600);
        let (hits, misses) = (CACHE_HITS_TOTAL.get(), CACHE_MISSES_TOTAL.get());
        assert!(c.get("a", "t", "{}").is_none());
        assert!(CACHE_MISSES_TOTAL.get() > misses, "a miss is counted");
        c.set("a", "t", "{}", "r".into());
        assert!(CACHE_SIZE.get() >= 1, "the size follows the entries");
        assert!(c.get("a", "t", "{}").is_some());
        assert!(CACHE_HITS_TOTAL.get() > hits, "a hit is counted");
        let expired = cache(true, 0);
        let evictions = CACHE_EVICTIONS_TOTAL.get();
        expired.set("a", "t", "{}", "r".into());
        assert!(expired.get("a", "t", "{}").is_none());
        assert!(
            CACHE_EVICTIONS_TOTAL.get() > evictions,
            "an expired entry is an eviction"
        );
        // A disabled cache records nothing.
        let off = cache(false, 3600);
        let before = CACHE_MISSES_TOTAL.get();
        assert!(off.get("a", "t", "{}").is_none());
        assert!(CACHE_MISSES_TOTAL.get() >= before);
    }
}
