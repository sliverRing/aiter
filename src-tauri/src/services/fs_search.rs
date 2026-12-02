use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use ignore::WalkBuilder;
use regex::{NoExpand, Regex, RegexBuilder};

use crate::contracts::{
    ContentReplaceFileSummary, ContentReplaceRequest, ContentReplaceResult, ContentSearchFileGroup,
    ContentSearchMatch, ContentSearchRequest, ContentSearchResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_service::{self, MAX_PEEK_READ_BYTES};

const DEFAULT_MAX_MATCHES: u32 = 500;
const HARD_MAX_MATCHES: u32 = 2000;
const MAX_LINE_CHARS: usize = 400;

struct CompiledGlob {
    has_slash: bool,
    regex: Regex,
}

fn compile_globs(raw: Option<&str>) -> Result<Vec<CompiledGlob>, AppError> {
    let Some(raw_val) = raw else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for item in raw_val.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let normalized = item.replace('\\', "/").trim_start_matches("./").to_string();
        let has_slash = normalized.contains('/');
        let mut pattern = String::from("^");
        let chars: Vec<char> = normalized.chars().collect();
        let mut idx = 0;
        while idx < chars.len() {
            match chars[idx] {
                '*' => {
                    if chars.get(idx + 1) == Some(&'*') {
                        if chars.get(idx + 2) == Some(&'/') {
                            pattern.push_str("(?:.*/)?");
                            idx += 3;
                        } else {
                            pattern.push_str(".*");
                            idx += 2;
                        }
                    } else {
                        pattern.push_str("[^/]*");
                        idx += 1;
                    }
                }
                '?' => {
                    pattern.push_str("[^/]");
                    idx += 1;
                }
                ch => {
                    pattern.push_str(&regex::escape(&ch.to_string()));
                    idx += 1;
                }
            }
        }
        pattern.push('$');
        let regex = Regex::new(&pattern).map_err(|err| {
            AppError::new(ErrorCode::InvalidInput, format!("Invalid glob: {err}"))
        })?;
        out.push(CompiledGlob { has_slash, regex });
    }
    Ok(out)
}

fn glob_matches(globs: &[CompiledGlob], rel_path: &str) -> bool {
    if globs.is_empty() {
        return false;
    }
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    globs.iter().any(|glob| {
        if glob.has_slash {
            glob.regex.is_match(rel_path)
        } else {
            glob.regex.is_match(file_name) || glob.regex.is_match(rel_path)
        }
    })
}

fn build_search_regex(
    query: &str,
    is_regex: bool,
    case_sensitive: bool,
    whole_word: bool,
) -> Result<Regex, AppError> {
    if query.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Search query cannot be empty",
        ));
    }
    let core = if is_regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let final_pattern = if whole_word {
        format!(r"\b(?:{core})\b")
    } else {
        core
    };
    RegexBuilder::new(&final_pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|err| AppError::new(ErrorCode::InvalidInput, format!("Invalid regex: {err}")))
}

fn is_ignored_dir_name(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "dist" | ".pnpm-store"
    )
}

fn collect_candidate_files(
    canon_root: &Path,
    includes: &[CompiledGlob],
    excludes: &[CompiledGlob],
    skipped_large_files: &mut u32,
) -> Vec<(String, PathBuf)> {
    let mut files = Vec::new();
    let walker = WalkBuilder::new(canon_root)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !(entry.file_type().is_some_and(|ft| ft.is_dir()) && is_ignored_dir_name(&name))
        })
        .build();

    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let path = entry.path().to_path_buf();
        let Ok(rel) = path.strip_prefix(canon_root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }
        if !includes.is_empty() && !glob_matches(includes, &rel_str) {
            continue;
        }
        if glob_matches(excludes, &rel_str) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.len() > MAX_PEEK_READ_BYTES {
                *skipped_large_files = skipped_large_files.saturating_add(1);
                continue;
            }
        }
        files.push((rel_str, path));
    }

    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn read_searchable_text(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn snippet_around_match(line: &str, byte_start: usize, byte_end: usize) -> (u32, u32, String) {
    let col_chars = line[..byte_start].chars().count();
    let match_chars = line[byte_start..byte_end].chars().count();
    let total_chars = line.chars().count();

    if total_chars <= MAX_LINE_CHARS {
        let col = u32::try_from(col_chars.saturating_add(1)).unwrap_or(u32::MAX);
        let len = u32::try_from(match_chars).unwrap_or(u32::MAX);
        return (col, len, line.to_string());
    }

    let win_start = col_chars.saturating_sub(120);
    let win_end = (win_start + MAX_LINE_CHARS).min(total_chars);
    let start_byte = line.char_indices().nth(win_start).map_or(0, |(idx, _)| idx);
    let end_byte = line
        .char_indices()
        .nth(win_end)
        .map_or(line.len(), |(idx, _)| idx);

    let mut text = String::new();
    let mut prefix_chars = 0usize;
    if win_start > 0 {
        text.push('…');
        prefix_chars = 1;
    }
    text.push_str(&line[start_byte..end_byte]);
    if win_end < total_chars {
        text.push('…');
    }

    let col = u32::try_from(
        prefix_chars
            .saturating_add(col_chars.saturating_sub(win_start))
            .saturating_add(1),
    )
    .unwrap_or(u32::MAX);
    let len = u32::try_from(match_chars).unwrap_or(u32::MAX);
    (col, len, text)
}

pub fn search_content(
    project_root: &str,
    req: &ContentSearchRequest,
) -> Result<ContentSearchResult, AppError> {
    let (canon_root, _) = fs_service::resolve_safe_path(project_root, "", true)?;
    let regex = build_search_regex(&req.query, req.is_regex, req.case_sensitive, req.whole_word)?;
    let includes = compile_globs(req.include_glob.as_deref())?;
    let excludes = compile_globs(req.exclude_glob.as_deref())?;
    let max_matches = req
        .max_matches
        .unwrap_or(DEFAULT_MAX_MATCHES)
        .clamp(1, HARD_MAX_MATCHES);

    let mut skipped_large_files = 0u32;
    let candidates =
        collect_candidate_files(&canon_root, &includes, &excludes, &mut skipped_large_files);

    let mut groups = Vec::new();
    let mut total_matches = 0u32;
    let mut truncated = false;

    'outer: for (rel_path, abs_path) in candidates {
        let Some(text) = read_searchable_text(&abs_path) else {
            continue;
        };
        let mut matches = Vec::new();
        for (line_idx, line) in text.lines().enumerate() {
            for m in regex.find_iter(line) {
                if total_matches >= max_matches {
                    truncated = true;
                    break 'outer;
                }
                let (column, match_length, line_text) =
                    snippet_around_match(line, m.start(), m.end());
                matches.push(ContentSearchMatch {
                    line_number: u32::try_from(line_idx.saturating_add(1)).unwrap_or(u32::MAX),
                    column,
                    match_length,
                    line_text,
                });
                total_matches = total_matches.saturating_add(1);
            }
        }
        if !matches.is_empty() {
            groups.push(ContentSearchFileGroup { rel_path, matches });
        }
    }

    let total_files = u32::try_from(groups.len()).unwrap_or(u32::MAX);
    Ok(ContentSearchResult {
        groups,
        total_matches,
        total_files,
        truncated,
        skipped_large_files,
    })
}

pub fn replace_content(
    project_root: &str,
    req: &ContentReplaceRequest,
) -> Result<ContentReplaceResult, AppError> {
    let (canon_root, _) = fs_service::resolve_safe_path(project_root, "", true)?;
    let regex = build_search_regex(&req.query, req.is_regex, req.case_sensitive, req.whole_word)?;
    let includes = compile_globs(req.include_glob.as_deref())?;
    let excludes = compile_globs(req.exclude_glob.as_deref())?;

    let candidates: Vec<(String, PathBuf)> = if let Some(rel_paths) = req.rel_paths.as_ref() {
        let mut seen = HashSet::new();
        let mut list = Vec::new();
        for rel_input in rel_paths {
            let (_, target) = fs_service::resolve_safe_path(project_root, rel_input, true)?;
            if !target.is_file() {
                continue;
            }
            let Ok(rel) = target.strip_prefix(&canon_root) else {
                continue;
            };
            let norm = rel.to_string_lossy().replace('\\', "/");
            if norm.is_empty() || !seen.insert(norm.clone()) {
                continue;
            }
            if let Ok(meta) = fs::metadata(&target) {
                if meta.len() > MAX_PEEK_READ_BYTES {
                    continue;
                }
            }
            list.push((norm, target));
        }
        list
    } else {
        let mut ignored_large = 0u32;
        collect_candidate_files(&canon_root, &includes, &excludes, &mut ignored_large)
    };

    let mut files = Vec::new();
    let mut total_replacements = 0u32;

    for (rel_path, abs_path) in candidates {
        let Some(content) = read_searchable_text(&abs_path) else {
            continue;
        };
        let count_usize = regex.find_iter(&content).count();
        if count_usize == 0 {
            continue;
        }
        let replacements = u32::try_from(count_usize).unwrap_or(u32::MAX);
        if !req.dry_run {
            let effective_replacement: std::borrow::Cow<'_, str> = if content.contains("\r\n")
                && req.replacement.contains('\n')
            {
                std::borrow::Cow::Owned(req.replacement.replace("\r\n", "\n").replace('\n', "\r\n"))
            } else {
                std::borrow::Cow::Borrowed(req.replacement.as_str())
            };
            let updated = if req.is_regex {
                regex.replace_all(&content, effective_replacement.as_ref())
            } else {
                regex.replace_all(&content, NoExpand(effective_replacement.as_ref()))
            };
            fs_service::write_file(project_root, &rel_path, updated.as_ref())?;
        }
        total_replacements = total_replacements.saturating_add(replacements);
        files.push(ContentReplaceFileSummary {
            rel_path,
            replacements,
        });
    }

    let total_files = u32::try_from(files.len()).unwrap_or(u32::MAX);
    Ok(ContentReplaceResult {
        files,
        total_replacements,
        total_files,
        dry_run: req.dry_run,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_temp_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("aiter_fs_search_{label}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::create_dir_all(dir.join("src"));
        let _ = fs::create_dir_all(dir.join("docs"));
        dir
    }

    #[test]
    fn searches_with_case_whole_word_regex_globs_and_skips_binary() {
        let dir = setup_temp_dir("search");
        let root = dir.to_string_lossy().to_string();
        let _ = fs::write(
            dir.join("src/app.ts"),
            "export function greetUser() {\n  const greeting = 'Greet';\n  return greeting;\n}\n",
        );
        let _ = fs::write(dir.join("docs/notes.md"), "# greetUser docs\ngreet\n");
        let _ = fs::write(dir.join("src/bin.dat"), b"greet\0\x01\x02");

        let exact = search_content(
            &root,
            &ContentSearchRequest {
                query: "greet".into(),
                is_regex: false,
                case_sensitive: true,
                whole_word: true,
                include_glob: Some("*.ts, *.md".into()),
                exclude_glob: Some("docs/**".into()),
                max_matches: None,
            },
        );
        assert!(matches!(&exact, Ok(r) if r.total_matches == 0 && r.total_files == 0));

        let regex_hits = search_content(
            &root,
            &ContentSearchRequest {
                query: r"greet\w+".into(),
                is_regex: true,
                case_sensitive: false,
                whole_word: false,
                include_glob: None,
                exclude_glob: Some("docs/**".into()),
                max_matches: None,
            },
        );
        assert!(matches!(
            &regex_hits,
            Ok(r) if r.total_files == 1
                && r.total_matches == 3
                && r.groups[0].rel_path == "src/app.ts"
                && r.groups[0].matches[0].line_number == 1
                && r.groups[0].matches[0].column == 17
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn previews_dry_run_replaces_with_and_without_regex_captures_and_blocks_traversal() {
        let dir = setup_temp_dir("replace");
        let root = dir.to_string_lossy().to_string();
        let _ = fs::write(dir.join("src/a.ts"), "const foo1 = 1;\nconst foo2 = 2;\n");

        let preview = replace_content(
            &root,
            &ContentReplaceRequest {
                query: r"foo(\d+)".into(),
                replacement: "bar_$1".into(),
                is_regex: true,
                case_sensitive: true,
                whole_word: false,
                include_glob: None,
                exclude_glob: None,
                rel_paths: None,
                dry_run: true,
            },
        );
        assert!(matches!(
            &preview,
            Ok(r) if r.dry_run && r.total_replacements == 2 && r.total_files == 1
        ));
        assert_eq!(
            fs::read_to_string(dir.join("src/a.ts")).ok().as_deref(),
            Some("const foo1 = 1;\nconst foo2 = 2;\n")
        );

        let applied = replace_content(
            &root,
            &ContentReplaceRequest {
                query: r"foo(\d+)".into(),
                replacement: "bar_$1".into(),
                is_regex: true,
                case_sensitive: true,
                whole_word: false,
                include_glob: None,
                exclude_glob: None,
                rel_paths: Some(vec!["src/a.ts".into()]),
                dry_run: false,
            },
        );
        assert!(matches!(&applied, Ok(r) if !r.dry_run && r.total_replacements == 2));
        assert_eq!(
            fs::read_to_string(dir.join("src/a.ts")).ok().as_deref(),
            Some("const bar_1 = 1;\nconst bar_2 = 2;\n")
        );

        let literal_no_expand = replace_content(
            &root,
            &ContentReplaceRequest {
                query: "bar_1".into(),
                replacement: "val_$1".into(),
                is_regex: false,
                case_sensitive: true,
                whole_word: false,
                include_glob: None,
                exclude_glob: None,
                rel_paths: Some(vec!["src/a.ts".into()]),
                dry_run: false,
            },
        );
        assert!(matches!(&literal_no_expand, Ok(r) if r.total_replacements == 1));
        assert_eq!(
            fs::read_to_string(dir.join("src/a.ts")).ok().as_deref(),
            Some("const val_$1 = 1;\nconst bar_2 = 2;\n")
        );

        let traversal = replace_content(
            &root,
            &ContentReplaceRequest {
                query: "bar".into(),
                replacement: "baz".into(),
                is_regex: false,
                case_sensitive: true,
                whole_word: false,
                include_glob: None,
                exclude_glob: None,
                rel_paths: Some(vec!["../escape.ts".into()]),
                dry_run: true,
            },
        );
        assert!(traversal.is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_content_preserves_crlf_line_endings() {
        let dir = setup_temp_dir("crlf_replace");
        let target = dir.join("src/crlf.ts");
        assert!(fs::write(&target, "const a = 1;\r\nconst b = 2;\r\n").is_ok());
        let root = dir.to_string_lossy().to_string();

        let res = replace_content(
            &root,
            &ContentReplaceRequest {
                query: "const a = 1;".into(),
                replacement: "const a = 10;\nconst a2 = 11;".into(),
                is_regex: false,
                case_sensitive: true,
                whole_word: false,
                include_glob: None,
                exclude_glob: None,
                rel_paths: Some(vec!["src/crlf.ts".into()]),
                dry_run: false,
            },
        );
        assert!(matches!(&res, Ok(r) if r.total_replacements == 1));
        assert_eq!(
            fs::read_to_string(&target).ok().as_deref(),
            Some("const a = 10;\r\nconst a2 = 11;\r\nconst b = 2;\r\n")
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
