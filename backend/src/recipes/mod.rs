//! Recipe schemas and generation business logic.

pub mod catalog;
pub mod model;
pub mod plan;
pub mod scaling;
pub mod service;
pub mod substitutes;
pub mod variety;

pub use service::{MenuService, ProgressFn, ServiceError, WeekProgress, WeekRequest, WeekSwapRequest};
