pub mod clipboard;
pub mod db;
pub mod db_dba;
pub mod db_query;
pub mod env;
pub mod fs;
pub mod git;
pub mod history;
pub mod layout;
pub mod lsp;
pub mod omni;
pub mod omni_bus;
pub mod omni_ops;
pub mod peek;
pub mod peer_link;
pub mod platform;
pub mod preset;
pub mod project;
pub mod pty;
pub mod remote;
pub mod settings;
pub mod skin;

pub use clipboard::*;
pub use db::*;
pub use db_dba::*;
pub use db_query::*;
pub use env::*;
pub use fs::*;
pub use git::*;
pub use history::*;
pub use layout::*;
pub use lsp::*;
pub use omni::*;
pub use omni_bus::*;
pub use omni_ops::*;
pub use peek::*;
pub use peer_link::*;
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
        ActiveAiSessionLocation, AgentAttentionKind, AgentStatusState, AiSessionBindRequest,
        AiSessionDeleteOutcome, AiSessionDeleteResult, AiSessionDetail, AiSessionMessage,
        AiSessionSummary, AppSettings, BackgroundCoverage, BackgroundFit, BackgroundMediaKind,
        BackgroundMediaMeta, CellMutation, CliIconId, CliInstallStatus, CliPreset,
        CommandHistoryEntry, ContentReplaceFileSummary, ContentReplaceRequest,
        ContentReplaceResult, ContentSearchFileGroup, ContentSearchMatch, ContentSearchRequest,
        ContentSearchResult, CtlCommandEvent, DbCellType, DbCellValue, DbColumnMeta,
        DbCompetitorApp, DbConnectionConfig, DbConnectionSaveRequest, DbConnectionTestResult,
        DbDdlPreviewResult, DbDesignerColumn, DbDesignerForeignKey, DbDesignerIndex,
        DbDiffChangeKind, DbDiscoveredSource, DbDriverStatusItem, DbDriverTier, DbEngine, DbEnvTag,
        DbExportFormat, DbExportRequest, DbExportResult, DbFilterCondition, DbFilterOp,
        DbForeignKeyMeta, DbImportFormat, DbImportRequest, DbImportResult,
        DbImportedConnectionCandidate, DbIndexMeta, DbMcpStatus, DbMutationKind, DbMutationPreview,
        DbParsedUri, DbQueryExecResult, DbQueryHistoryEntry, DbQueryRiskKind, DbRedisCommandResult,
        DbRedisFieldEntry, DbRedisKeyDetail, DbRedisKeyEntry, DbRedisScanRequest,
        DbRedisScanResult, DbRedisUpdateRequest, DbRedisValueType, DbRoutineMeta, DbSchemaDiffItem,
        DbSchemaDiffRequest, DbSchemaDiffResult, DbSchemaNode, DbSchemaTree, DbSessionStatus,
        DbSortSpec, DbSourceOrigin, DbSslMode, DbTableDesignSpec, DbTableMeta,
        DbTransferEngineMode, DbTransferProgressEvent, DbTriggerMeta, DetectResult, DetectStatus,
        DirEntryNode, DiscoveredPeer, DockerContainerInfo, DraftHistoryEntry, DriverCapabilities,
        EnvProbeSource, EnvSummary, ExecOptions, FileChunkReadResult, FileReadResult,
        FinderActionStatus, FormatFileResult, FsChangedEvent, FsEntryKind, FuzzyFileMatch,
        GitBranchItem, GitBranchOverview, GitCommitFileEntry, GitCommitResult, GitDiffResult,
        GitDiffScope, GitFileStatus, GitHunkAction, GitLogEntry, GitStashAction, GitStashItem,
        GitStatusChangedEvent, GitStatusSnapshot, GitSyncAction, GitSyncResult,
        GitWorktreeCreateRequest, GitWorktreeCreateResult, GitWorktreeItem, HistoryScope,
        HotExitDbTabEntry, HotExitState, HotExitTabEntry, IdeBridgeActionEvent,
        IdeContextSyncRequest, IdeDiagnosticItem, IdeSelectionRange, ImagePreviewResult,
        InstallRecipe, KvmCorner, KvmEdgeSide, KvmModifierProfile, KvmPreferencesUpdate,
        LayoutCommandEvent, LocalePreference, LoginStartupStatus, LspDetectItem, LspRpcRecvEvent,
        LspServerId, LspStartResult, MediaPreviewKind, MediaPreviewResult, MutationReceipt,
        OmniActionEvent, OmniAgentInboxResult, OmniAgentMessage, OmniAgentMessageKind,
        OmniAgentProfile, OmniAgentSendResult, OmniBoardTask, OmniBoardTaskResult,
        OmniBoardTaskStatus, OmniCommandBlock, OmniContextInspectResult, OmniDialogueAskResult,
        OmniDialogueDismissEvent, OmniDialogueKind, OmniDialogueOption, OmniDialoguePromptEvent,
        OmniDialogueReplyRequest, OmniFileLease, OmniFileLeaseConflict, OmniFileLeaseResult,
        OmniGlassSnapshot, OmniGlassTabSummary, OmniListPresetsResult, OmniLspLocationItem,
        OmniLspQueryEvent, OmniLspQueryKind, OmniLspQueryReplyRequest, OmniLspQueryResult,
        OmniNotifyEvent, OmniPaneHydrateResult, OmniPaneMirrorInput, OmniPaneMode,
        OmniPaneReadResult, OmniPaneSendResult, OmniPaneSnapshot, OmniPaneSpawnResult,
        OmniPaneWaitResult, OmniPresetInfo, OmniReviewLineComment, OmniReviewPromptEvent,
        OmniReviewReplyRequest, OmniReviewResult, OmniSharedContextEntry, OmniSharedContextResult,
        OmniSplitNode, OmniTabMirror, OmniWhoamiResponse, OmniWindowMirrorSyncRequest,
        OmniWindowSnapshot, OmniWorkspaceSnapshot, OmniWorktreeEntry, OmniWorktreeListResult,
        OmniWorktreeMergeCheckResult, OmniWorktreeMergeResult, PairingSessionView, PaneStatus,
        PathRegisterPlan, PathRegisterResult, PeekDetachedClosedEvent, PeekInjectEvent,
        PeekInjectKind, PeekOpenFileEvent, PeekViewMode, PeerBeamItem, PeerBeamKind,
        PeerBeamSendRequest, PeerCapabilityScope, PeerGrantUpdateRequest, PeerKvmStatus,
        PeerLatencyUpdate, PeerLinkStatusSnapshot, PeerPairingDirection, PeerPairingPhase,
        PeerRouteKind, PlatformStatus, PresetInstallRecipes, ProgressState, ProjectConfig,
        ProjectConfigPatch, ProjectLastLayout, ProjectSummary, PromptSnippet, PtyExitEvent,
        PtyOscCwdEvent, PtyProgress, PtySpawnRequest, PtySpawnResponse, PtyStatusEvent,
        PtyTailResponse, QueryColumnMeta, QueryResultSet, RemoteSendToAiEvent, SavedClipboardImage,
        SavedWindowEntry, SessionCliKind, SftpBindHostResult, SftpTransferResult, SkinDefinition,
        SplitLayoutNode, SshAuthMethod, SshConfigHostPatchRequest, SshDiscoveredHost, SshEnvTag,
        SshHostConfig, SshHostRole, SshHostSaveRequest, SshHostSource, SshHostStats,
        SshHostTestResult, SshTunnelAcquireRequest, SshTunnelInfo, SshTunnelStatus,
        TablePageRequest, TerminalCursorStyle, TrustedPeerInfo, VibrancyMaterial,
        WindowBootContext, WindowOpenDbWorkbenchResult, WindowOpenProjectResult,
        WindowOpenRemoteSftpResult, WindowOpenScratchResult, WindowOpenSshWorkbenchResult,
        WindowRestorePlan, WorkspaceKind,
    };

    #[test]
    #[allow(clippy::too_many_lines)]
    fn export_bindings() -> Result<(), Box<dyn std::error::Error>> {
        let cfg = Config::from_env();
        ErrorCode::export_all(&cfg)?;
        AppErrorPayload::export_all(&cfg)?;
        PaneStatus::export_all(&cfg)?;
        ProgressState::export_all(&cfg)?;
        PtyProgress::export_all(&cfg)?;
        AgentStatusState::export_all(&cfg)?;
        AgentAttentionKind::export_all(&cfg)?;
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
        MediaPreviewKind::export_all(&cfg)?;
        MediaPreviewResult::export_all(&cfg)?;
        FormatFileResult::export_all(&cfg)?;
        LayoutCommandEvent::export_all(&cfg)?;
        LocalePreference::export_all(&cfg)?;
        TerminalCursorStyle::export_all(&cfg)?;
        BackgroundMediaKind::export_all(&cfg)?;
        BackgroundCoverage::export_all(&cfg)?;
        BackgroundFit::export_all(&cfg)?;
        BackgroundMediaMeta::export_all(&cfg)?;
        AppSettings::export_all(&cfg)?;
        WorkspaceKind::export_all(&cfg)?;
        WindowBootContext::export_all(&cfg)?;
        WindowOpenScratchResult::export_all(&cfg)?;
        WindowOpenDbWorkbenchResult::export_all(&cfg)?;
        WindowOpenSshWorkbenchResult::export_all(&cfg)?;
        CliInstallStatus::export_all(&cfg)?;
        FinderActionStatus::export_all(&cfg)?;
        PlatformStatus::export_all(&cfg)?;
        LoginStartupStatus::export_all(&cfg)?;
        PeerLatencyUpdate::export_all(&cfg)?;
        CtlCommandEvent::export_all(&cfg)?;
        IdeSelectionRange::export_all(&cfg)?;
        IdeDiagnosticItem::export_all(&cfg)?;
        IdeContextSyncRequest::export_all(&cfg)?;
        IdeBridgeActionEvent::export_all(&cfg)?;
        CliIconId::export_all(&cfg)?;
        CliPreset::export_all(&cfg)?;
        DetectStatus::export_all(&cfg)?;
        DetectResult::export_all(&cfg)?;
        InstallRecipe::export_all(&cfg)?;
        PresetInstallRecipes::export_all(&cfg)?;
        PromptSnippet::export_all(&cfg)?;
        SplitLayoutNode::export_all(&cfg)?;
        ProjectLastLayout::export_all(&cfg)?;
        SavedWindowEntry::export_all(&cfg)?;
        WindowRestorePlan::export_all(&cfg)?;
        SessionCliKind::export_all(&cfg)?;
        HistoryScope::export_all(&cfg)?;
        AiSessionSummary::export_all(&cfg)?;
        AiSessionBindRequest::export_all(&cfg)?;
        AiSessionMessage::export_all(&cfg)?;
        AiSessionDetail::export_all(&cfg)?;
        ActiveAiSessionLocation::export_all(&cfg)?;
        AiSessionDeleteOutcome::export_all(&cfg)?;
        AiSessionDeleteResult::export_all(&cfg)?;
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
        GitWorktreeCreateRequest::export_all(&cfg)?;
        GitWorktreeCreateResult::export_all(&cfg)?;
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
        SshHostRole::export_all(&cfg)?;
        SshHostConfig::export_all(&cfg)?;
        SshConfigHostPatchRequest::export_all(&cfg)?;
        SshDiscoveredHost::export_all(&cfg)?;
        SftpBindHostResult::export_all(&cfg)?;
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
        HotExitDbTabEntry::export_all(&cfg)?;
        DbEngine::export_all(&cfg)?;
        DbDriverTier::export_all(&cfg)?;
        DbEnvTag::export_all(&cfg)?;
        DbSslMode::export_all(&cfg)?;
        DbFilterOp::export_all(&cfg)?;
        DbMutationKind::export_all(&cfg)?;
        DbExportFormat::export_all(&cfg)?;
        DbImportFormat::export_all(&cfg)?;
        DbSourceOrigin::export_all(&cfg)?;
        DbCompetitorApp::export_all(&cfg)?;
        DbCellType::export_all(&cfg)?;
        DbRedisValueType::export_all(&cfg)?;
        DbQueryRiskKind::export_all(&cfg)?;
        DbDiffChangeKind::export_all(&cfg)?;
        DbTransferEngineMode::export_all(&cfg)?;
        DriverCapabilities::export_all(&cfg)?;
        DbDriverStatusItem::export_all(&cfg)?;
        DbConnectionConfig::export_all(&cfg)?;
        DbConnectionSaveRequest::export_all(&cfg)?;
        DbConnectionTestResult::export_all(&cfg)?;
        DbParsedUri::export_all(&cfg)?;
        DbDiscoveredSource::export_all(&cfg)?;
        DbImportedConnectionCandidate::export_all(&cfg)?;
        DbSessionStatus::export_all(&cfg)?;
        DbColumnMeta::export_all(&cfg)?;
        DbForeignKeyMeta::export_all(&cfg)?;
        DbIndexMeta::export_all(&cfg)?;
        DbTriggerMeta::export_all(&cfg)?;
        DbRoutineMeta::export_all(&cfg)?;
        DbTableMeta::export_all(&cfg)?;
        DbSchemaNode::export_all(&cfg)?;
        DbSchemaTree::export_all(&cfg)?;
        DbFilterCondition::export_all(&cfg)?;
        DbSortSpec::export_all(&cfg)?;
        TablePageRequest::export_all(&cfg)?;
        DbCellValue::export_all(&cfg)?;
        QueryColumnMeta::export_all(&cfg)?;
        QueryResultSet::export_all(&cfg)?;
        ExecOptions::export_all(&cfg)?;
        DbQueryExecResult::export_all(&cfg)?;
        CellMutation::export_all(&cfg)?;
        DbMutationPreview::export_all(&cfg)?;
        MutationReceipt::export_all(&cfg)?;
        DbQueryHistoryEntry::export_all(&cfg)?;
        DbRedisScanRequest::export_all(&cfg)?;
        DbRedisKeyEntry::export_all(&cfg)?;
        DbRedisScanResult::export_all(&cfg)?;
        DbRedisFieldEntry::export_all(&cfg)?;
        DbRedisKeyDetail::export_all(&cfg)?;
        DbRedisUpdateRequest::export_all(&cfg)?;
        DbRedisCommandResult::export_all(&cfg)?;
        DbDesignerColumn::export_all(&cfg)?;
        DbDesignerIndex::export_all(&cfg)?;
        DbDesignerForeignKey::export_all(&cfg)?;
        DbTableDesignSpec::export_all(&cfg)?;
        DbDdlPreviewResult::export_all(&cfg)?;
        DbSchemaDiffRequest::export_all(&cfg)?;
        DbSchemaDiffItem::export_all(&cfg)?;
        DbSchemaDiffResult::export_all(&cfg)?;
        DbExportRequest::export_all(&cfg)?;
        DbExportResult::export_all(&cfg)?;
        DbImportRequest::export_all(&cfg)?;
        DbImportResult::export_all(&cfg)?;
        DbTransferProgressEvent::export_all(&cfg)?;
        DbMcpStatus::export_all(&cfg)?;
        PeerCapabilityScope::export_all(&cfg)?;
        PeerRouteKind::export_all(&cfg)?;
        KvmCorner::export_all(&cfg)?;
        KvmEdgeSide::export_all(&cfg)?;
        KvmModifierProfile::export_all(&cfg)?;
        PeerPairingDirection::export_all(&cfg)?;
        PeerPairingPhase::export_all(&cfg)?;
        PeerBeamKind::export_all(&cfg)?;
        DiscoveredPeer::export_all(&cfg)?;
        TrustedPeerInfo::export_all(&cfg)?;
        PairingSessionView::export_all(&cfg)?;
        PeerBeamItem::export_all(&cfg)?;
        PeerKvmStatus::export_all(&cfg)?;
        KvmPreferencesUpdate::export_all(&cfg)?;
        PeerLinkStatusSnapshot::export_all(&cfg)?;
        PeerGrantUpdateRequest::export_all(&cfg)?;
        PeerBeamSendRequest::export_all(&cfg)?;
        OmniSplitNode::export_all(&cfg)?;
        OmniPaneMode::export_all(&cfg)?;
        OmniGlassTabSummary::export_all(&cfg)?;
        OmniGlassSnapshot::export_all(&cfg)?;
        OmniPaneMirrorInput::export_all(&cfg)?;
        OmniTabMirror::export_all(&cfg)?;
        OmniWindowMirrorSyncRequest::export_all(&cfg)?;
        OmniPaneSnapshot::export_all(&cfg)?;
        OmniWindowSnapshot::export_all(&cfg)?;
        OmniWorkspaceSnapshot::export_all(&cfg)?;
        OmniWhoamiResponse::export_all(&cfg)?;
        OmniPresetInfo::export_all(&cfg)?;
        OmniListPresetsResult::export_all(&cfg)?;
        OmniCommandBlock::export_all(&cfg)?;
        OmniPaneReadResult::export_all(&cfg)?;
        OmniContextInspectResult::export_all(&cfg)?;
        OmniPaneSendResult::export_all(&cfg)?;
        OmniPaneWaitResult::export_all(&cfg)?;
        OmniPaneSpawnResult::export_all(&cfg)?;
        OmniActionEvent::export_all(&cfg)?;
        OmniDialogueKind::export_all(&cfg)?;
        OmniDialogueOption::export_all(&cfg)?;
        OmniDialoguePromptEvent::export_all(&cfg)?;
        OmniDialogueDismissEvent::export_all(&cfg)?;
        OmniDialogueReplyRequest::export_all(&cfg)?;
        OmniDialogueAskResult::export_all(&cfg)?;
        OmniReviewLineComment::export_all(&cfg)?;
        OmniReviewPromptEvent::export_all(&cfg)?;
        OmniReviewReplyRequest::export_all(&cfg)?;
        OmniReviewResult::export_all(&cfg)?;
        OmniNotifyEvent::export_all(&cfg)?;
        OmniAgentProfile::export_all(&cfg)?;
        OmniAgentMessageKind::export_all(&cfg)?;
        OmniAgentMessage::export_all(&cfg)?;
        OmniAgentSendResult::export_all(&cfg)?;
        OmniAgentInboxResult::export_all(&cfg)?;
        OmniBoardTaskStatus::export_all(&cfg)?;
        OmniBoardTask::export_all(&cfg)?;
        OmniBoardTaskResult::export_all(&cfg)?;
        OmniFileLease::export_all(&cfg)?;
        OmniFileLeaseConflict::export_all(&cfg)?;
        OmniFileLeaseResult::export_all(&cfg)?;
        OmniSharedContextEntry::export_all(&cfg)?;
        OmniSharedContextResult::export_all(&cfg)?;
        OmniPaneHydrateResult::export_all(&cfg)?;
        OmniWorktreeEntry::export_all(&cfg)?;
        OmniWorktreeListResult::export_all(&cfg)?;
        OmniWorktreeMergeCheckResult::export_all(&cfg)?;
        OmniWorktreeMergeResult::export_all(&cfg)?;
        OmniLspQueryKind::export_all(&cfg)?;
        OmniLspLocationItem::export_all(&cfg)?;
        OmniLspQueryEvent::export_all(&cfg)?;
        OmniLspQueryReplyRequest::export_all(&cfg)?;
        OmniLspQueryResult::export_all(&cfg)?;
        Ok(())
    }
}
