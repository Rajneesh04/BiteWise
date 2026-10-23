//! Recipe schemas and generation business logic.

pub mod model;
pub mod plan;
pub mod scaling;
pub mod service;
pub mod substitutes;

pub use service::{MenuService, ServiceError, WeekRequest, WeekSwapRequest};
