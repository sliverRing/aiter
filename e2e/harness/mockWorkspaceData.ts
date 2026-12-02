import type {
  AppSettings,
  CliPreset,
  DbConnectionConfig,
  DetectResult,
  DirEntryNode,
  GitBranchOverview,
  GitStatusSnapshot,
  HotExitState,
  PresetInstallRecipes,
  ProjectConfig,
} from '../../src/core/contracts/generated';

export const DEMO_PROJECT_ROOT = '/workspace/demo-service';
export const DEMO_HOME_DIR = '/Users/tester';

export interface MockHarnessSeed {
  projectRoot: string;
  homeDir: string;
  openProjectOnBoot: boolean;
  install?: { recipes: PresetInstallRecipes[]; exitCode: number; detected: DetectResult };
  database?: { connections: DbConnectionConfig[]; hotExit: HotExitState };
  settings: AppSettings;
  presets: CliPreset[];
  detectMap: Record<string, DetectResult>;
  projectConfig: ProjectConfig;
  files: Record<string, string>;
  dirs: Record<string, DirEntryNode[]>;
  gitStatus: GitStatusSnapshot;
  gitBranches: GitBranchOverview;
}

export function createDefaultMockSeed(overrides?: Partial<MockHarnessSeed>): MockHarnessSeed {
  const presets: CliPreset[] = [
    {
      id: 'claude',
      name: 'Claude Code',
      shortLabel: 'Claude',
      icon: 'cli-claude',
      command: 'claude',
      args: [],
      resumeArgs: ['--continue'],
      env: null,
      detectBin: 'claude',
      fileRefTemplate: '@{{relPath}} ',
      lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\x1b[13;2u',
      imagePasteMode: 'template',
      triggers: ['Waiting for approval'],
      builtin: true,
      enabled: true,
      order: 1,
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      shortLabel: 'Codex',
      icon: 'cli-codex',
      command: 'codex',
      args: ['--disable', 'tui_workspace'],
      resumeArgs: ['resume', '--last'],
      env: null,
      detectBin: 'codex',
      fileRefTemplate: '@{{relPath}} ',
      lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\x1b\r',
      imagePasteMode: 'template',
      triggers: ['Waiting for approval'],
      builtin: true,
      enabled: true,
      order: 2,
    },
    {
      id: 'antigravity',
      name: 'Antigravity CLI',
      shortLabel: 'Antigravity',
      icon: 'cli-antigravity',
      command: 'agy',
      args: [],
      resumeArgs: ['--continue'],
      env: null,
      detectBin: 'agy',
      fileRefTemplate: '@{{relPath}} ',
      lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\x1b[13;2u',
      imagePasteMode: 'template',
      triggers: ['Waiting for approval'],
      builtin: true,
      enabled: true,
      order: 3,
    },
    {
      id: 'aider',
      name: 'Aider',
      shortLabel: 'Aider',
      icon: 'cli-aider',
      command: 'aider',
      args: [],
      resumeArgs: ['--restore-chat-history'],
      env: null,
      detectBin: 'aider',
      fileRefTemplate: '/add {{relPath}}\n',
      lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\x1b\r',
      imagePasteMode: 'path',
      triggers: ['Waiting for approval'],
      builtin: true,
      enabled: true,
      order: 4,
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      shortLabel: 'OpenCode',
      icon: 'cli-opencode',
      command: 'opencode',
      args: [],
      resumeArgs: ['--continue'],
      env: null,
      detectBin: 'opencode',
      fileRefTemplate: '@{{relPath}} ',
      lineRefTemplate: '@{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\x1b[13;2u',
      imagePasteMode: 'template',
      triggers: ['Waiting for approval'],
      builtin: true,
      enabled: true,
      order: 5,
    },
    {
      id: 'shell',
      name: 'Default Shell',
      shortLabel: 'Shell',
      icon: 'cli-shell',
      command: '',
      args: [],
      resumeArgs: null,
      env: null,
      detectBin: null,
      fileRefTemplate: '{{relPath}} ',
      lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
      newlineSequence: '\n',
      imagePasteMode: 'path',
      triggers: [],
      builtin: true,
      enabled: true,
      order: 6,
    },
  ];

  const detectMap: Record<string, DetectResult> = {
    claude: {
      installed: true,
      status: 'inPath',
      binPath: '/usr/local/bin/claude',
      missingPathDir: null,
    },
    codex: {
      installed: true,
      status: 'inPath',
      binPath: '/usr/local/bin/codex',
      missingPathDir: null,
    },
    antigravity: {
      installed: true,
      status: 'inPath',
      binPath: '/usr/local/bin/agy',
      missingPathDir: null,
    },
    aider: {
      installed: true,
      status: 'inPath',
      binPath: '/usr/local/bin/aider',
      missingPathDir: null,
    },
    opencode: {
      installed: true,
      status: 'inPath',
      binPath: '/usr/local/bin/opencode',
      missingPathDir: null,
    },
  };

  const files: Record<string, string> = {
    'README.md': '# Demo Service\n\nLocal-first Go + TypeScript workspace fixture.\n',
    'go.mod': 'module example.com/demo-service\n\ngo 1.23\n',
    'cmd/server/main.go': 'package main\n\nfunc main() {\n\tprintln("booting demo-service")\n}\n',
    'api/v1/attendance.go': 'package v1\n\ntype AttendanceReq struct {\n\tUserID int64\n}\n',
    'api/v1/schedule.go': 'package v1\n\ntype ScheduleReq struct {\n\tShiftID string\n}\n',
    'api/v1/approval.go': 'package v1\n\ntype ApprovalReq struct {\n\tTicketID string\n}\n',
    'internal/attendance/attendance.go':
      'package attendance\n\nfunc CheckIn() error {\n\treturn nil\n}\n',
    'internal/service/batch_resolve.go':
      'package service\n\nfunc BatchResolve(ids []int64) int {\n\treturn len(ids)\n}\n',
    'internal/service/delete.go':
      'package service\n\nfunc DeleteRecord(id int64) error {\n\treturn nil\n}\n',
    'internal/service/alarm.go':
      'package service\n\nfunc TriggerAlarm(code string) {\n\tprintln(code)\n}\n',
    'internal/service/current_user.go':
      'package service\n\nfunc CurrentUser() string {\n\treturn "admin"\n}\n',
    'internal/service/export_csv.go':
      'package service\n\nfunc ExportCsv() []byte {\n\treturn []byte("id,name\\n")\n}\n',
    'internal/service/audit_log.go': 'package service\n\nfunc WriteAudit(action string) {}\n',
    'internal/service/quota_guard.go':
      'package service\n\nfunc CheckQuota(uid int64) bool {\n\treturn uid > 0\n}\n',
    'internal/service/session_sync.go':
      'package service\n\nfunc SyncSession(token string) bool {\n\treturn token != ""\n}\n',
    'internal/service/webhook_dispatch.go':
      'package service\n\nfunc DispatchWebhook(url string) error {\n\treturn nil\n}\n',
  };

  const dirs: Record<string, DirEntryNode[]> = {
    '': [
      { name: 'api', relPath: 'api', isDir: true, isIgnored: false },
      { name: 'cmd', relPath: 'cmd', isDir: true, isIgnored: false },
      { name: 'internal', relPath: 'internal', isDir: true, isIgnored: false },
      { name: 'go.mod', relPath: 'go.mod', isDir: false, isIgnored: false },
      { name: 'README.md', relPath: 'README.md', isDir: false, isIgnored: false },
    ],
    api: [{ name: 'v1', relPath: 'api/v1', isDir: true, isIgnored: false }],
    'api/v1': [
      { name: 'approval.go', relPath: 'api/v1/approval.go', isDir: false, isIgnored: false },
      { name: 'attendance.go', relPath: 'api/v1/attendance.go', isDir: false, isIgnored: false },
      { name: 'schedule.go', relPath: 'api/v1/schedule.go', isDir: false, isIgnored: false },
    ],
    cmd: [{ name: 'server', relPath: 'cmd/server', isDir: true, isIgnored: false }],
    'cmd/server': [
      { name: 'main.go', relPath: 'cmd/server/main.go', isDir: false, isIgnored: false },
    ],
    internal: [
      { name: 'attendance', relPath: 'internal/attendance', isDir: true, isIgnored: false },
      { name: 'service', relPath: 'internal/service', isDir: true, isIgnored: false },
    ],
    'internal/attendance': [
      {
        name: 'attendance.go',
        relPath: 'internal/attendance/attendance.go',
        isDir: false,
        isIgnored: false,
      },
    ],
    'internal/service': [
      { name: 'alarm.go', relPath: 'internal/service/alarm.go', isDir: false, isIgnored: false },
      {
        name: 'audit_log.go',
        relPath: 'internal/service/audit_log.go',
        isDir: false,
        isIgnored: false,
      },
      {
        name: 'batch_resolve.go',
        relPath: 'internal/service/batch_resolve.go',
        isDir: false,
        isIgnored: false,
      },
      {
        name: 'current_user.go',
        relPath: 'internal/service/current_user.go',
        isDir: false,
        isIgnored: false,
      },
      { name: 'delete.go', relPath: 'internal/service/delete.go', isDir: false, isIgnored: false },
      {
        name: 'export_csv.go',
        relPath: 'internal/service/export_csv.go',
        isDir: false,
        isIgnored: false,
      },
      {
        name: 'quota_guard.go',
        relPath: 'internal/service/quota_guard.go',
        isDir: false,
        isIgnored: false,
      },
      {
        name: 'session_sync.go',
        relPath: 'internal/service/session_sync.go',
        isDir: false,
        isIgnored: false,
      },
      {
        name: 'webhook_dispatch.go',
        relPath: 'internal/service/webhook_dispatch.go',
        isDir: false,
        isIgnored: false,
      },
    ],
  };

  const settings: AppSettings = {
    skinId: 'obsidian-pro',
    locale: 'zh-CN',
    glassEnabled: true,
    fxEnabled: true,
    monoFont: null,
    terminalFontSize: 13,
    terminalLineHeight: 1.25,
    terminalScrollback: 5000,
    terminalCursorStyle: 'block',
    terminalCursorBlink: false,
    copyOnSelect: false,
    trayEnabled: true,
    quickTerminalEnabled: false,
    quickTerminalHotkey: 'Alt+Space',
    quickTerminalHideOnBlur: true,
    quickTerminalWidth: 920,
    quickTerminalHeight: 460,
    formatOnSave: false,
    editorVimMode: false,
    lspEnabled: false,
    lspIdleTimeoutSecs: 300,
    allowScrollbackClear: false,
    macOptionIsMeta: true,
    terminalMinContrast: 4.5,
    backgroundEnabled: false,
    backgroundPath: null,
    backgroundKind: 'image',
    backgroundCoverage: 'full',
    backgroundFit: 'cover',
    backgroundBlurPx: 12,
    backgroundOpacity: 0.25,
    omniAutoMountEnabled: true,
  };

  const projectConfig: ProjectConfig = {
    path: DEMO_PROJECT_ROOT,
    name: 'demo-service',
    lastOpenedAt: '2026-11-27T10:00:00.000Z',
    gitBranch: 'main',
    autoLaunchPresetId: null,
    sidebarWidth: 240,
    sidebarCollapsed: false,
    lastLayout: null,
    customPresets: [],
    trustLocalBinaries: false,
  };

  return {
    projectRoot: DEMO_PROJECT_ROOT,
    homeDir: DEMO_HOME_DIR,
    openProjectOnBoot: true,
    settings,
    presets,
    detectMap,
    projectConfig,
    files,
    dirs,
    gitStatus: {
      isRepo: true,
      branch: 'main',
      entries: { 'internal/service/batch_resolve.go': 'modified' },
      stagedEntries: {},
      unstagedEntries: { 'internal/service/batch_resolve.go': 'modified' },
      ahead: 0,
      behind: 0,
      upstream: 'origin/main',
    },
    gitBranches: {
      currentBranch: 'main',
      branches: [
        {
          name: 'main',
          isCurrent: true,
          upstream: 'origin/main',
          lastCommitSubject: 'init demo-service',
        },
      ],
      worktrees: [],
    },
    ...overrides,
  };
}
