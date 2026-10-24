//! Counts model calls and tokens as reported by the provider. Shared by the
//! Rig backend (tokens) and the LLM generator (calls, invalid responses).

use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Default)]
pub struct UsageMeter {
    calls: AtomicU64,
    failed_calls: AtomicU64,
    invalid_responses: AtomicU64,
    input_tokens: AtomicU64,
    output_tokens: AtomicU64,
    /// Calls whose provider response did not report token counts.
    unreported: AtomicU64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct UsageSnapshot {
    pub calls: u64,
    pub failed_calls: u64,
    pub invalid_responses: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub unreported: u64,
}

impl UsageSnapshot {
    pub fn since(self, earlier: UsageSnapshot) -> UsageSnapshot {
        UsageSnapshot {
            calls: self.calls - earlier.calls,
            failed_calls: self.failed_calls - earlier.failed_calls,
            invalid_responses: self.invalid_responses - earlier.invalid_responses,
            input_tokens: self.input_tokens - earlier.input_tokens,
            output_tokens: self.output_tokens - earlier.output_tokens,
            unreported: self.unreported - earlier.unreported,
        }
    }
}

impl UsageMeter {
    pub fn record_tokens(&self, input: Option<u64>, output: Option<u64>) {
        match (input, output) {
            (Some(i), Some(o)) => {
                self.input_tokens.fetch_add(i, Ordering::Relaxed);
                self.output_tokens.fetch_add(o, Ordering::Relaxed);
            }
            _ => {
                self.unreported.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    pub fn record_call(&self, ok: bool) {
        self.calls.fetch_add(1, Ordering::Relaxed);
        if !ok {
            self.failed_calls.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn record_invalid(&self) {
        self.invalid_responses.fetch_add(1, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> UsageSnapshot {
        UsageSnapshot {
            calls: self.calls.load(Ordering::Relaxed),
            failed_calls: self.failed_calls.load(Ordering::Relaxed),
            invalid_responses: self.invalid_responses.load(Ordering::Relaxed),
            input_tokens: self.input_tokens.load(Ordering::Relaxed),
            output_tokens: self.output_tokens.load(Ordering::Relaxed),
            unreported: self.unreported.load(Ordering::Relaxed),
        }
    }
}
