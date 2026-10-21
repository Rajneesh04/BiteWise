//! Provider-specific adaptation. Providers differ in structured-output support
//! and required parameters; only this table needs updating for a new provider.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderProfile {
    pub vendor: String,
    /// Send the JSON schema through the provider's native structured-output
    /// feature. Otherwise the schema is embedded in the prompt.
    pub native_structured_output: bool,
    /// Explicit output-token budget, for providers that require one.
    pub max_tokens: Option<u64>,
}

impl ProviderProfile {
    pub fn for_vendor(vendor: &str) -> Self {
        let (native, max_tokens) = match vendor {
            "openai" | "azure" => (true, None),
            // Anthropic requires max_tokens on every request.
            "anthropic" => (true, Some(8192)),
            "gemini" => (true, None),
            // OpenAI-compatible dialects vary in schema support: use prompted JSON.
            _ => (false, Some(8192)),
        };
        Self { vendor: vendor.to_string(), native_structured_output: native, max_tokens }
    }
}
