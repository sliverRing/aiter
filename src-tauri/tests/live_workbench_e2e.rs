use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aiter_lib::contracts::{
    ContentReplaceRequest, ContentSearchRequest, DbConnectionConfig, DbConnectionSaveRequest,
    DbEngine, DbEnvTag, DbSslMode, EnvProbeSource, ExecOptions, FsEntryKind, GitDiffScope,
    GitHunkAction, GitStashAction, GitSyncAction, GitWorktreeCreateRequest, PtyExitEvent,
    PtyOscCwdEvent, PtySpawnRequest, PtyStatusEvent, TablePageRequest,
};
use aiter_lib::error::AppError;
use aiter_lib::services::config_io::detect_git_branch_with_path;
use aiter_lib::services::db::DbManager;
use aiter_lib::services::env_probe::EnvService;
use aiter_lib::services::history::HistoryService;
use aiter_lib::services::platform::secret_store::SecretStore;
use aiter_lib::services::pty_runner::{PtyEventSink, PtyOutputSink};
use aiter_lib::services::pty_service::{PortablePtyManager, PtyManager};
use aiter_lib::services::ssh_service::SshHostService;
use aiter_lib::services::ssh_tunnel::SshTunnelManager;
use aiter_lib::services::{fs_search, fs_service, git_checkpoint, git_ops, git_service};

#[derive(Default)]
struct InMemorySecrets(Mutex<HashMap<String, String>>);

impl SecretStore for InMemorySecrets {
    fn set_secret(&self, id: &str, val: &str) -> Result<(), AppError> {
        if let Ok(mut g) = self.0.lock() {
            g.insert(id.to_string(), val.to_string());
        }
        Ok(())
    }
    fn get_secret(&self, id: &str) -> Result<Option<String>, AppError> {
        Ok(self.0.lock().ok().and_then(|g| g.get(id).cloned()))
    }
    fn delete_secret(&self, id: &str) -> Result<(), AppError> {
        if let Ok(mut g) = self.0.lock() {
            g.remove(id);
        }
        Ok(())
    }
}

struct TempSandbox {
    root: PathBuf,
}

impl TempSandbox {
    fn new(prefix: &str) -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!(
            "aiter-live-{prefix}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let canon = fs::canonicalize(&dir).map_err(|e| e.to_string())?;
        Ok(Self { root: canon })
    }
}

impl Drop for TempSandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn run_git_checked(cwd: &Path, args: &[&str]) -> Result<(), String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!(
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

#[test]
#[allow(clippy::too_many_lines)]
fn live_real_workspace_and_full_git_lifecycle() -> Result<(), String> {
    let env_service = EnvService::new();
    let resolved = env_service.get_or_probe();
    #[cfg(unix)]
    if resolved.source != EnvProbeSource::LoginShell {
        return Err(format!(
            "Expected LoginShell env probe on live Unix host, got {:?} ({}ms)",
            resolved.source, resolved.duration_ms
        ));
    }
    let summary = env_service.summary();
    if !summary.detected_bins.iter().any(|b| b == "git") {
        return Err("Expected git binary in probed environment".to_string());
    }

    // 1. Read-only inspection against the real Aiter repository itself
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let real_workspace = manifest_dir
        .parent()
        .ok_or_else(|| "Missing workspace parent".to_string())?;
    let real_root = real_workspace.to_string_lossy().to_string();

    let top_entries =
        fs_service::read_dir(&real_root, "", false).map_err(|e| format!("read_dir: {e:?}"))?;
    if !top_entries.iter().any(|e| e.name == "package.json") {
        return Err("Real workspace read_dir missing package.json".to_string());
    }
    let fuzzy = fs_service::fuzzy_search(&real_root, "GitCommitSyncBar", 10)
        .map_err(|e| format!("fuzzy_search: {e:?}"))?;
    if !fuzzy
        .iter()
        .any(|m| m.rel_path.ends_with("GitCommitSyncBar.tsx"))
    {
        return Err(
            "Real workspace fuzzy_search failed to locate GitCommitSyncBar.tsx".to_string(),
        );
    }

    let real_status = git_service::get_status_with_env(&real_root, Some(&resolved.env_map))
        .map_err(|e| format!("real git_status: {e:?}"))?;
    if !real_status.is_repo {
        return Err("Real workspace git_status did not recognize git repo".to_string());
    }
    let real_logs = git_ops::list_log_with_env(&real_root, 5, Some(&resolved.env_map))
        .map_err(|e| format!("real git_log: {e:?}"))?;
    if real_logs.is_empty() {
        return Err("Real workspace git_log returned empty".to_string());
    }

    let sandbox = TempSandbox::new("git")?;
    let secret_store: Arc<dyn SecretStore> = Arc::new(InMemorySecrets::default());
    let ssh_service = SshHostService::new(sandbox.root.join("ssh-data"), secret_store);
    let _ = ssh_service
        .discover_project_hosts(&real_root)
        .map_err(|e| format!("discover_project_hosts real_root: {e:?}"))?;

    // 2. Full mutating Git + File + Search/Replace + Checkpoint + Worktree lifecycle in isolated repo
    let bare_remote = sandbox.root.join("origin.git");
    let repo_dir = sandbox.root.join("work");
    let collab_dir = sandbox.root.join("collab");
    fs::create_dir_all(&bare_remote).map_err(|e| e.to_string())?;
    fs::create_dir_all(&repo_dir).map_err(|e| e.to_string())?;
    run_git_checked(&bare_remote, &["init", "--bare"])?;
    run_git_checked(&repo_dir, &["init", "-b", "main"])?;
    run_git_checked(&repo_dir, &["config", "user.email", "live@aiter.local"])?;
    run_git_checked(&repo_dir, &["config", "user.name", "Aiter Live"])?;
    let bare_str = bare_remote.to_string_lossy().to_string();
    run_git_checked(&repo_dir, &["remote", "add", "origin", &bare_str])?;
    run_git_checked(
        &repo_dir,
        &[
            "remote",
            "add",
            "ssh-mirror",
            "git@github.com:aiter-org/demo.git",
        ],
    )?;
    let discovered_ssh = ssh_service
        .discover_project_hosts(&repo_dir.to_string_lossy())
        .map_err(|e| format!("discover_project_hosts sandbox: {e:?}"))?;
    if discovered_ssh.is_empty() {
        return Err("Expected SSH remote host discovery from git@ remote".to_string());
    }

    // Unborn branch detection must succeed before first commit
    let unborn_branch =
        detect_git_branch_with_path(&repo_dir, resolved.env_map.get("PATH").map(String::as_str));
    if unborn_branch.as_deref() != Some("main") {
        return Err(format!(
            "Expected unborn branch 'main', got {unborn_branch:?}"
        ));
    }

    let repo_str = repo_dir.to_string_lossy().to_string();
    fs_service::create_entry(&repo_str, "src", FsEntryKind::Dir)
        .map_err(|e| format!("create dir: {e:?}"))?;
    fs_service::write_file(
        &repo_str,
        "src/app.ts",
        "export const mode = 'alpha';\nexport const port = 8080;\n",
    )
    .map_err(|e| format!("write_file: {e:?}"))?;

    // Search & batch replace (dry_run -> real replace)
    let search_res = fs_search::search_content(
        &repo_str,
        &ContentSearchRequest {
            query: "alpha".to_string(),
            is_regex: false,
            case_sensitive: true,
            whole_word: true,
            include_glob: Some("src/**".to_string()),
            exclude_glob: None,
            max_matches: Some(50),
        },
    )
    .map_err(|e| format!("search_content: {e:?}"))?;
    if search_res.total_matches != 1 {
        return Err(format!(
            "Expected 1 search match, got {}",
            search_res.total_matches
        ));
    }

    let dry_rep = fs_search::replace_content(
        &repo_str,
        &ContentReplaceRequest {
            query: "alpha".to_string(),
            replacement: "beta".to_string(),
            is_regex: false,
            case_sensitive: true,
            whole_word: true,
            include_glob: None,
            exclude_glob: None,
            rel_paths: None,
            dry_run: true,
        },
    )
    .map_err(|e| format!("replace dry_run: {e:?}"))?;
    if dry_rep.total_replacements != 1 {
        return Err("Expected dry_run replace count 1".to_string());
    }
    let real_rep = fs_search::replace_content(
        &repo_str,
        &ContentReplaceRequest {
            query: "alpha".to_string(),
            replacement: "beta".to_string(),
            is_regex: false,
            case_sensitive: true,
            whole_word: true,
            include_glob: None,
            exclude_glob: None,
            rel_paths: None,
            dry_run: false,
        },
    )
    .map_err(|e| format!("replace apply: {e:?}"))?;
    if real_rep.total_replacements != 1 {
        return Err("Expected real replace count 1 after dry_run".to_string());
    }

    // Smart stage all -> commit -> push main -> create new branch without upstream -> push auto -u
    git_ops::stage_files_with_env(&repo_str, &[], Some(&resolved.env_map))
        .map_err(|e| format!("stage all: {e:?}"))?;
    let c1 = git_ops::commit_with_env(
        &repo_str,
        "feat: initial beta",
        false,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("initial commit: {e:?}"))?;
    if c1.hash.is_empty() {
        return Err("Expected non-empty short hash from commit".to_string());
    }
    git_ops::sync_with_env(&repo_str, GitSyncAction::Push, Some(&resolved.env_map))
        .map_err(|e| format!("push main: {e:?}"))?;

    git_ops::checkout_branch_with_env(&repo_str, "feat/live-sync", true, Some(&resolved.env_map))
        .map_err(|e| format!("checkout -b: {e:?}"))?;
    fs_service::write_file(
        &repo_str,
        "src/app.ts",
        "export const mode = 'gamma';\nexport const port = 8080;\n",
    )
    .map_err(|e| format!("write gamma: {e:?}"))?;
    git_ops::stage_files_with_env(&repo_str, &[], Some(&resolved.env_map))
        .map_err(|e| format!("stage gamma: {e:?}"))?;
    git_ops::commit_with_env(
        &repo_str,
        "feat: gamma on new branch",
        false,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("commit gamma: {e:?}"))?;

    // Configure dual pushurl (origin.git + mirror.git) matching real Gitee + GitHub mirror setups
    let mirror_remote = sandbox.root.join("mirror.git");
    fs::create_dir_all(&mirror_remote).map_err(|e| e.to_string())?;
    run_git_checked(&mirror_remote, &["init", "--bare"])?;
    let mirror_str = mirror_remote.to_string_lossy().to_string();
    run_git_checked(
        &repo_dir,
        &["remote", "set-url", "--add", "--push", "origin", &bare_str],
    )?;
    run_git_checked(
        &repo_dir,
        &[
            "remote",
            "set-url",
            "--add",
            "--push",
            "origin",
            &mirror_str,
        ],
    )?;

    // Push on brand-new branch with NO upstream must auto-set-upstream and push to BOTH pushurls
    git_ops::sync_with_env(&repo_str, GitSyncAction::Push, Some(&resolved.env_map))
        .map_err(|e| format!("push new branch auto -u: {e:?}"))?;

    // Amend already-pushed commit -> regular Push fails -> PushForceWithLease updates BOTH pushurls without stale-info failure
    git_ops::commit_with_env(
        &repo_str,
        "feat: gamma amended",
        true,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("amend commit: {e:?}"))?;
    let rejected = git_ops::sync_with_env(&repo_str, GitSyncAction::Push, Some(&resolved.env_map));
    let Some(rej_err) = rejected.err() else {
        return Err("Expected normal push after amend to be rejected".to_string());
    };
    if rej_err.message.contains("hint:") {
        return Err(format!(
            "Expected hint: noise stripped, got: {}",
            rej_err.message
        ));
    }
    git_ops::sync_with_env(
        &repo_str,
        GitSyncAction::PushForceWithLease,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("pushForceWithLease across dual pushurl: {e:?}"))?;

    // Partial-push recovery: pushurl #1 & local origin/feat/live-sync already updated, pushurl #2 still behind
    git_ops::commit_with_env(
        &repo_str,
        "feat: gamma amended twice",
        true,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("amend twice: {e:?}"))?;
    run_git_checked(
        &repo_dir,
        &[
            "push",
            "--force",
            &bare_str,
            "HEAD:refs/heads/feat/live-sync",
        ],
    )?;
    run_git_checked(
        &repo_dir,
        &["update-ref", "refs/remotes/origin/feat/live-sync", "HEAD"],
    )?;
    git_ops::sync_with_env(
        &repo_str,
        GitSyncAction::PushForceWithLease,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("pushForceWithLease partial-push recovery: {e:?}"))?;

    // Collaborator pushes new commit while local has a commit + unstaged edit -> Pull (--rebase --autostash)
    let collab_str = collab_dir.to_string_lossy().to_string();
    run_git_checked(
        &sandbox.root,
        &["clone", "-b", "feat/live-sync", &bare_str, &collab_str],
    )?;
    run_git_checked(&collab_dir, &["config", "user.email", "collab@aiter.local"])?;
    run_git_checked(&collab_dir, &["config", "user.name", "Collab"])?;
    fs::write(collab_dir.join("README.md"), "# Remote doc\n").map_err(|e| e.to_string())?;
    run_git_checked(&collab_dir, &["add", "README.md"])?;
    run_git_checked(&collab_dir, &["commit", "-m", "docs: remote readme"])?;
    run_git_checked(&collab_dir, &["push", "origin", "feat/live-sync"])?;

    fs_service::write_file(&repo_str, "src/extra.ts", "export const extra = 1;\n")
        .map_err(|e| format!("write extra: {e:?}"))?;
    git_ops::stage_files_with_env(
        &repo_str,
        &["src/extra.ts".to_string()],
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("stage extra: {e:?}"))?;
    git_ops::commit_with_env(
        &repo_str,
        "feat: local extra",
        false,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("commit extra: {e:?}"))?;
    fs_service::write_file(
        &repo_str,
        "src/app.ts",
        "export const mode = 'gamma';\nexport const port = 9090;\n",
    )
    .map_err(|e| format!("unstaged edit before pull: {e:?}"))?;

    git_ops::sync_with_env(&repo_str, GitSyncAction::Pull, Some(&resolved.env_map))
        .map_err(|e| format!("pull --rebase --autostash: {e:?}"))?;
    if !repo_dir.join("README.md").is_file() {
        return Err("Expected pulled README.md after rebase".to_string());
    }
    let app_after_pull = fs_service::read_file(&repo_str, "src/app.ts")
        .map_err(|e| format!("read app.ts: {e:?}"))?;
    if !app_after_pull.content.contains("9090") {
        return Err(
            "Expected autostashed unstaged edit (port 9090) preserved after pull".to_string(),
        );
    }

    // Hunk discard + Stash save/pop + TurnCheckpoint restore + Worktree create/remove
    let diff = git_service::diff_file_with_scope_and_env(
        &repo_str,
        "src/app.ts",
        GitDiffScope::Worktree,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("diff_file: {e:?}"))?;
    git_ops::apply_hunk_with_env(
        &repo_str,
        "src/app.ts",
        &diff.unified_patch,
        GitHunkAction::Stage,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("stage hunk: {e:?}"))?;
    git_ops::apply_hunk_with_env(
        &repo_str,
        "src/app.ts",
        &diff.unified_patch,
        GitHunkAction::Unstage,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("unstage hunk: {e:?}"))?;

    git_ops::stash_action_with_env(
        &repo_str,
        GitStashAction::Save,
        None,
        Some("live-stash"),
        true,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("stash save: {e:?}"))?;
    let stashes = git_ops::list_stashes_with_env(&repo_str, Some(&resolved.env_map))
        .map_err(|e| format!("stash list: {e:?}"))?;
    if stashes.is_empty() {
        return Err("Expected saved stash entry".to_string());
    }
    git_ops::stash_action_with_env(
        &repo_str,
        GitStashAction::Pop,
        Some(&stashes[0].reference),
        None,
        false,
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("stash pop: {e:?}"))?;

    let history = HistoryService::new(sandbox.root.join("hist")).map_err(|e| format!("{e:?}"))?;
    let cp_res =
        git_checkpoint::create_checkpoint(&history, &repo_str, "pane-1", Some(&resolved.env_map))
            .map_err(|e| format!("checkpoint create: {e:?}"))?;
    let cp = cp_res
        .checkpoint
        .ok_or_else(|| "Expected checkpoint created".to_string())?;
    fs_service::write_file(&repo_str, "src/broken.ts", "broken();\n")
        .map_err(|e| format!("write broken: {e:?}"))?;
    git_checkpoint::restore_checkpoint(&history, &repo_str, &cp.id, Some(&resolved.env_map))
        .map_err(|e| format!("checkpoint restore: {e:?}"))?;
    if repo_dir.join("src/broken.ts").exists() {
        return Err("Expected untracked src/broken.ts removed on checkpoint restore".to_string());
    }

    let wt = git_ops::create_worktree_with_env(
        &GitWorktreeCreateRequest {
            project_root: repo_str.clone(),
            branch_name: "feat/wt-agent".to_string(),
            base_ref: None,
        },
        Some(&resolved.env_map),
    )
    .map_err(|e| format!("worktree create: {e:?}"))?;
    git_ops::remove_worktree_with_env(&repo_str, &wt.path, true, Some(&resolved.env_map))
        .map_err(|e| format!("worktree remove: {e:?}"))?;

    Ok(())
}

struct TestPtyOutput(Arc<Mutex<Vec<u8>>>);

impl PtyOutputSink for TestPtyOutput {
    fn send(&self, chunk: Vec<u8>) -> bool {
        if let Ok(mut g) = self.0.lock() {
            g.extend_from_slice(&chunk);
        }
        true
    }
}

struct NoopPtyEvents;

impl PtyEventSink for NoopPtyEvents {
    fn on_status(&self, _event: PtyStatusEvent) {}
    fn on_osc_cwd(&self, _event: PtyOscCwdEvent) {}
    fn on_exit(&self, _event: PtyExitEvent) {}
}

#[test]
#[allow(clippy::too_many_lines)]
fn live_pty_and_sqlite_prod_guard_e2e() -> Result<(), String> {
    let sandbox = TempSandbox::new("pty-db")?;
    let env_service = EnvService::new();

    #[cfg(unix)]
    {
        let pty_mgr =
            PortablePtyManager::new(env_service.clone(), sandbox.root.join("shell-integration"));
        let output_buf = Arc::new(Mutex::new(Vec::<u8>::new()));

        let mut extra_env = HashMap::new();
        extra_env.insert("AITER_LIVE_MARKER".to_string(), "777".to_string());
        extra_env.insert("HOME".to_string(), sandbox.root.display().to_string());
        extra_env.insert("ZDOTDIR".to_string(), sandbox.root.display().to_string());

        let spawned = pty_mgr
            .spawn(
                &PtySpawnRequest {
                    window_label: "main".to_string(),
                    pane_id: Some("pane-live".to_string()),
                    cwd: Some(sandbox.root.to_string_lossy().to_string()),
                    preset_id: Some("shell".to_string()),
                    command: Some("/bin/sh".to_string()),
                    args: None,
                    env: Some(extra_env),
                    triggers: None,
                    ssh_host_id: None,
                    ssh_remote_dir: None,
                    cols: 100,
                    rows: 30,
                    pixel_width: None,
                    pixel_height: None,
                },
                Arc::new(TestPtyOutput(Arc::clone(&output_buf))),
                Arc::new(NoopPtyEvents),
            )
            .map_err(|e| format!("pty spawn: {e:?}"))?;

        pty_mgr
            .write(
                &spawned.pty_id,
                b"printf '__PTY_OK_%s__\\n' \"$AITER_LIVE_MARKER\"\n",
            )
            .map_err(|e| format!("pty write: {e:?}"))?;

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut matched = false;
        while Instant::now() < deadline {
            let text = output_buf
                .lock()
                .map_or_default(|b| String::from_utf8_lossy(&b).to_string());
            if text.contains("__PTY_OK_777__") {
                matched = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let _ = pty_mgr.kill(&spawned.pty_id);
        if !matched {
            return Err("Real PTY did not echo __PTY_OK_777__ within 4s".to_string());
        }
    }

    // Real SQLite DB + PROD read-only guard + unlock + schema tree + table page + relock
    let secret_store: Arc<dyn SecretStore> = Arc::new(InMemorySecrets::default());
    let ssh_service = Arc::new(SshHostService::new(
        sandbox.root.join("ssh"),
        Arc::clone(&secret_store),
    ));
    let tunnel_mgr = Arc::new(SshTunnelManager::new(ssh_service));
    let db_mgr = DbManager::new(sandbox.root.join("db-meta"), secret_store, tunnel_mgr)
        .with_env_service(Arc::new(env_service));

    let sqlite_file = sandbox.root.join("prod_sample.sqlite3");
    fs::File::create(&sqlite_file).map_err(|e| e.to_string())?;
    let saved = db_mgr
        .save_connection(DbConnectionSaveRequest {
            config: DbConnectionConfig {
                id: String::new(),
                name: "prod-ledger".to_string(),
                engine: DbEngine::Sqlite,
                env_tag: DbEnvTag::Prod,
                host: None,
                port: None,
                database: None,
                username: None,
                file_path: Some(sqlite_file.to_string_lossy().to_string()),
                ssl_mode: DbSslMode::Disable,
                ca_cert_path: None,
                ssh_host_id: None,
                secret_ref_id: None,
                tls_secret_ref_id: None,
                read_only: false,
                mcp_readonly_allowed: true,
                pinned_project_roots: Vec::new(),
                workbench_visible: true,
                redis_db: None,
                extra_params: HashMap::new(),
            },
            password: None,
            clear_password: false,
            tls_passphrase: None,
            clear_tls_passphrase: false,
            discovered_source_id: None,
        })
        .map_err(|e| format!("db save_connection: {e:?}"))?;

    let sess = db_mgr
        .connect(&saved.id, None)
        .map_err(|e| format!("db connect: {e:?}"))?;
    if !sess.effective_read_only {
        return Err("Expected PROD connection to start read-only".to_string());
    }
    let exec_opts = ExecOptions {
        confirm_unsafe: true,
        max_rows: Some(100),
        timeout_secs: Some(10),
        explain: false,
    };
    let blocked = db_mgr.execute_query(
        &saved.id,
        "q1",
        "CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT NOT NULL)",
        &exec_opts,
        None,
    );
    if blocked.is_ok() {
        return Err("Expected PROD write query to be blocked before unlock".to_string());
    }

    let unlocked = db_mgr
        .unlock_prod_session(&saved.id, "prod-ledger", Some(120))
        .map_err(|e| format!("unlock_prod: {e:?}"))?;
    if unlocked.effective_read_only {
        return Err("Expected PROD connection unlocked".to_string());
    }
    db_mgr
        .execute_query(
            &saved.id,
            "q2",
            "CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT NOT NULL)",
            &exec_opts,
            None,
        )
        .map_err(|e| format!("create table: {e:?}"))?;
    db_mgr
        .execute_query(
            &saved.id,
            "q3",
            "INSERT INTO orders (id, item) VALUES (1, 'ceramic'), (2, 'obsidian')",
            &exec_opts,
            None,
        )
        .map_err(|e| format!("insert rows: {e:?}"))?;

    let schema_tree = db_mgr
        .inspect_schema(&saved.id, None, None)
        .map_err(|e| format!("inspect_schema: {e:?}"))?;
    if !schema_tree
        .schemas
        .iter()
        .flat_map(|s| &s.tables)
        .any(|t| t.name == "orders")
    {
        return Err("Expected 'orders' table in inspected schema tree".to_string());
    }

    let page = db_mgr
        .query_table_page(
            &TablePageRequest {
                connection_id: saved.id.clone(),
                schema: None,
                table: "orders".to_string(),
                page: 0,
                page_size: 50,
                filters: Vec::new(),
                sort: None,
            },
            None,
        )
        .map_err(|e| format!("query_table_page: {e:?}"))?;
    if page.rows.len() != 2 {
        return Err(format!(
            "Expected 2 rows in orders, got {}",
            page.rows.len()
        ));
    }

    let relocked = db_mgr
        .relock_prod_session(&saved.id)
        .map_err(|e| format!("relock_prod: {e:?}"))?;
    if !relocked.effective_read_only {
        return Err("Expected PROD session relocked".to_string());
    }
    db_mgr.disconnect_all();
    Ok(())
}
