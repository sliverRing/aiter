pub mod clipboard;
pub mod env;
pub mod fs;
pub mod git;
pub mod history;
pub mod layout;
pub mod lsp;
pub mod peek;
pub mod platform;
pub mod preset;
pub mod project;
pub mod pty;
pub mod remote;
pub mod settings;
pub mod skin;

pub use clipboard::*;
pub use env::*;
pub use fs::*;
pub use git::*;
pub use history::*;
pub use layout::*;
pub use lsp::*;
pub use peek::*;
pub use platform::*;
pub use preset::*;
pub use project::*;
pub use pty::*;
pub use remote::*;
pub use settings::*;
pub use skin::*;

#[cfg(test)]
mod bindings {
    use ts_rs::{Config, TS};

    use crate::error::{AppErrorPayload, ErrorCode};

    use super::{
        AiSessionDetail, AiSessionMessage, AiSessionSummary, AppSettings, CliIconId,
        CliInstallStatus, CliPreset, CommandHistoryEntry, ContentReplaceFileSummary,
        ContentReplaceRequest, ContentReplaceResult, ContentSearchFileGroup, ContentSearchMatch,
        ContentSearchRequest, ContentSearchResult, DetectResult, DetectStatus, DirEntryNode,
        DockerContainerInfo, DraftHistoryEntry, EnvProbeSource, EnvSummary, FileChunkReadResult,
        FileReadResult, FinderActionStatus, FormatFileResult, FsChangedEvent, FsEntryKind,
        FuzzyFileMatch, GitBranchItem, GitBranchOverview, GitCommitFileEntry, GitCommitResult,
        GitDiffResult, GitDiffScope, GitFileStatus, GitHunkAction, GitLogEntry, GitStashAction,
        GitStashItem, GitStatusChangedEvent, GitStatusSnapshot, GitSyncAction, GitSyncResult,
        GitWorktreeItem, HistoryScope, HotExitState, HotExitTabEntry, ImagePreviewResult,
        InstallRecipe, LayoutCommandEvent, LocalePreference, LspDetectItem, LspRpcRecvEvent,
        LspServerId, LspStartResult, NamedLayoutTemplate, PaneStatus, PathRegisterPlan,
        PathRegisterResult, PeekDetachedClosedEvent, PeekInjectEvent, PeekInjectKind,
        PeekOpenFileEvent, PeekViewMode, PlatformStatus, PresetInstallRecipes, ProjectConfig,
        ProjectConfigPatch, ProjectLastLayout, ProjectSummary, PromptSnippet, PtyExitEvent,
        PtyOscCwdEvent, PtySpawnRequest, PtySpawnResponse, PtyStatusEvent, PtyTailResponse,
        RemoteSendToAiEvent, SavedClipboardImage, SavedWindowEntry, SessionCliKind,
        SftpTransferResult, SkinDefinition, SplitLayoutNode, SshAuthMethod, SshEnvTag,
        SshHostConfig, SshHostSaveRequest, SshHostSource, SshHostStats, SshHostTestResult,
        SshTunnelAcquireRequest, SshTunnelInfo, SshTunnelStatus, StartupBehavior,
        TerminalCursorStyle, VibrancyMaterial, WindowBootContext, WindowOpenProjectResult,
        WindowOpenRemoteSftpResult, WindowOpenScratchResult, WindowRestorePlan, WorkspaceKind,
        WorkspaceSnapshotRecord,
    };

    #[test]
    #[allow(clippy::too_many_lines)]
    fn export_bindings() -> Result<(), Box<dyn std::error::Error>> {
        let cfg = Config::from_env();
        ErrorCode::export_all(&cfg)?;
        AppErrorPayload::export_all(&cfg)?;
        PaneStatus::export_all(&cfg)?;
        PtySpawnRequest::export_all(&cfg)?;
        PtySpawnResponse::export_all(&cfg)?;
        PtyStatusEvent::export_all(&cfg)?;
        PtyOscCwdEvent::export_all(&cfg)?;
        PtyExitEvent::export_all(&cfg)?;
        PtyTailResponse::export_all(&cfg)?;
        EnvProbeSource::export_all(&cfg)?;
        EnvSummary::export_all(&cfg)?;
        PathRegisterPlan::export_all(&cfg)?;
        PathRegisterResult::export_all(&cfg)?;
        FsEntryKind::export_all(&cfg)?;
        DirEntryNode::export_all(&cfg)?;
        FuzzyFileMatch::export_all(&cfg)?;
        FileReadResult::export_all(&cfg)?;
        FileChunkReadResult::export_all(&cfg)?;
        FsChangedEvent::export_all(&cfg)?;
        ContentSearchRequest::export_all(&cfg)?;
        ContentSearchMatch::export_all(&cfg)?;
        ContentSearchFileGroup::export_all(&cfg)?;
        ContentSearchResult::export_all(&cfg)?;
        ContentReplaceRequest::export_all(&cfg)?;
        ContentReplaceFileSummary::export_all(&cfg)?;
        ContentReplaceResult::export_all(&cfg)?;
        ImagePreviewResult::export_all(&cfg)?;
        FormatFileResult::export_all(&cfg)?;
        LayoutCommandEvent::export_all(&cfg)?;
        LocalePreference::export_all(&cfg)?;
        TerminalCursorStyle::export_all(&cfg)?;
        StartupBehavior::export_all(&cfg)?;
        AppSettings::export_all(&cfg)?;
        WorkspaceKind::export_all(&cfg)?;
        WindowBootContext::export_all(&cfg)?;
        WindowOpenScratchResult::export_all(&cfg)?;
        CliInstallStatus::export_all(&cfg)?;
        FinderActionStatus::export_all(&cfg)?;
        PlatformStatus::export_all(&cfg)?;
        CliIconId::export_all(&cfg)?;
        CliPreset::export_all(&cfg)?;
        DetectStatus::export_all(&cfg)?;
        DetectResult::export_all(&cfg)?;
        InstallRecipe::export_all(&cfg)?;
        PresetInstallRecipes::export_all(&cfg)?;
        PromptSnippet::export_all(&cfg)?;
        SplitLayoutNode::export_all(&cfg)?;
        ProjectLastLayout::export_all(&cfg)?;
        WorkspaceSnapshotRecord::export_all(&cfg)?;
        NamedLayoutTemplate::export_all(&cfg)?;
        SavedWindowEntry::export_all(&cfg)?;
        WindowRestorePlan::export_all(&cfg)?;
        SessionCliKind::export_all(&cfg)?;
        HistoryScope::export_all(&cfg)?;
        AiSessionSummary::export_all(&cfg)?;
        AiSessionMessage::export_all(&cfg)?;
        AiSessionDetail::export_all(&cfg)?;
        CommandHistoryEntry::export_all(&cfg)?;
        DraftHistoryEntry::export_all(&cfg)?;
        HotExitTabEntry::export_all(&cfg)?;
        HotExitState::export_all(&cfg)?;
        ProjectConfig::export_all(&cfg)?;
        ProjectConfigPatch::export_all(&cfg)?;
        ProjectSummary::export_all(&cfg)?;
        WindowOpenProjectResult::export_all(&cfg)?;
        VibrancyMaterial::export_all(&cfg)?;
        SkinDefinition::export_all(&cfg)?;
        SavedClipboardImage::export_all(&cfg)?;
        GitFileStatus::export_all(&cfg)?;
        GitDiffScope::export_all(&cfg)?;
        GitStatusSnapshot::export_all(&cfg)?;
        GitDiffResult::export_all(&cfg)?;
        GitStatusChangedEvent::export_all(&cfg)?;
        GitHunkAction::export_all(&cfg)?;
        GitSyncAction::export_all(&cfg)?;
        GitSyncResult::export_all(&cfg)?;
        GitCommitResult::export_all(&cfg)?;
        GitBranchItem::export_all(&cfg)?;
        GitWorktreeItem::export_all(&cfg)?;
        GitBranchOverview::export_all(&cfg)?;
        GitStashAction::export_all(&cfg)?;
        GitStashItem::export_all(&cfg)?;
        GitCommitFileEntry::export_all(&cfg)?;
        GitLogEntry::export_all(&cfg)?;
        PeekViewMode::export_all(&cfg)?;
        PeekOpenFileEvent::export_all(&cfg)?;
        PeekInjectKind::export_all(&cfg)?;
        PeekInjectEvent::export_all(&cfg)?;
        PeekDetachedClosedEvent::export_all(&cfg)?;
        LspServerId::export_all(&cfg)?;
        LspDetectItem::export_all(&cfg)?;
        LspStartResult::export_all(&cfg)?;
        LspRpcRecvEvent::export_all(&cfg)?;
        SshAuthMethod::export_all(&cfg)?;
        SshEnvTag::export_all(&cfg)?;
        SshHostSource::export_all(&cfg)?;
        SshHostConfig::export_all(&cfg)?;
        SshHostSaveRequest::export_all(&cfg)?;
        SshHostTestResult::export_all(&cfg)?;
        SshHostStats::export_all(&cfg)?;
        DockerContainerInfo::export_all(&cfg)?;
        SshTunnelStatus::export_all(&cfg)?;
        SshTunnelAcquireRequest::export_all(&cfg)?;
        SshTunnelInfo::export_all(&cfg)?;
        WindowOpenRemoteSftpResult::export_all(&cfg)?;
        SftpTransferResult::export_all(&cfg)?;
        RemoteSendToAiEvent::export_all(&cfg)?;
        Ok(())
    }
}
