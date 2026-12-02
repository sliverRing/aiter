pub mod cli_args;
pub mod cli_mount;
pub mod client;
pub mod dialogue;
pub mod dispatcher;
pub mod dispatcher_ui;
pub mod endpoint;
pub mod mcp_bridge;
pub mod mirror;
pub mod runtime_shims;

#[cfg(test)]
mod cli_args_tests;
#[cfg(test)]
mod cli_mount_tests;
#[cfg(test)]
mod dialogue_tests;
#[cfg(test)]
mod dispatcher_tests;
#[cfg(test)]
mod endpoint_tests;
#[cfg(test)]
mod mcp_bridge_tests;

pub use dialogue::OmniDialogueBroker;
pub use mirror::WorkspaceMirrorRegistry;
