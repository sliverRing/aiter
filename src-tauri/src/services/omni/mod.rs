pub mod agent_bus;
mod agent_bus_context;
mod agent_bus_glob;
pub mod caller_pid;
pub mod cli_args;
mod cli_args_bus;
pub mod cli_mount;
pub mod client;
pub mod dialogue;
pub mod dispatcher;
mod dispatcher_bus;
mod dispatcher_bus_wake;
mod dispatcher_context;
mod dispatcher_pane;
mod dispatcher_pane_wait;
pub mod dispatcher_ui;
mod dispatcher_worktree;
pub mod endpoint;
pub mod mcp_bridge;
pub mod mcp_tools;
pub mod mirror;
mod mirror_read;
pub mod pane_tokens;
pub mod runtime_shims;

#[cfg(test)]
mod agent_bus_tests;
#[cfg(test)]
mod cli_args_tests;
#[cfg(test)]
mod cli_mount_tests;
#[cfg(test)]
mod dialogue_tests;
#[cfg(test)]
mod dispatcher_bus_tests;
#[cfg(test)]
mod dispatcher_pane_tests;
#[cfg(test)]
mod dispatcher_tests;
#[cfg(test)]
mod dispatcher_worktree_tests;
#[cfg(test)]
mod endpoint_tests;
#[cfg(test)]
mod mcp_bridge_tests;

pub use agent_bus::OmniAgentBus;
pub use dialogue::{new_cancel_registry, OmniCancelRegistry, OmniDialogueBroker};
pub use mirror::WorkspaceMirrorRegistry;
pub use pane_tokens::OmniPaneTokenRegistry;
