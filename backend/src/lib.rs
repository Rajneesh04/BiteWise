//! MenuGoblin backend library. `main.rs` wires configuration and serves
//! [`api::router`]; everything else is testable without a server.

pub mod ai;
pub mod api;
pub mod entitlements;
pub mod eval;
pub mod nutrition;
pub mod recipes;
pub mod store;
pub mod validation;
