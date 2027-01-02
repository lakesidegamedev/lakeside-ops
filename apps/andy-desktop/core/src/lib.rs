//! Everything Andy for desktop does that is not drawing: talking to Andy's
//! server, keeping keys, opening folders, local models and the studio tools.
//! No window code lives here, so all of it runs under plain `cargo test`.
pub mod client;
pub mod error;
pub mod files;
pub mod loopback;
pub mod plans;
pub mod providers;
pub mod relay;
pub mod routes;
pub mod settings;
pub mod sse;
pub mod tools;
pub mod vault;
pub mod machine;
pub mod worker;

use std::sync::Arc;

/// Where news for the window goes.
pub type Emit = Arc<dyn Fn(serde_json::Value) + Send + Sync>;
