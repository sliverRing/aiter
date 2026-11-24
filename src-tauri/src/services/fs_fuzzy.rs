use crate::contracts::FuzzyFileMatch;

pub fn score_fuzzy_path(rel_path: &str, query: &str) -> Option<u32> {
    let q_chars: Vec<char> = query.trim().to_lowercase().chars().collect();
    if q_chars.is_empty() {
        let len_penalty = u32::try_from(rel_path.len().min(200)).unwrap_or(200);
        return Some(500_u32.saturating_sub(len_penalty));
    }

    let path_chars: Vec<char> = rel_path.to_lowercase().chars().collect();
    let file_name_start = rel_path
        .rfind('/')
        .map_or(0, |idx| rel_path[..=idx].chars().count());

    let mut q_idx = 0;
    let mut score: u32 = 100;
    let mut consecutive: u32 = 0;
    let mut first_match: Option<usize> = None;

    for (p_idx, &ch) in path_chars.iter().enumerate() {
        if q_idx < q_chars.len() && ch == q_chars[q_idx] {
            if first_match.is_none() {
                first_match = Some(p_idx);
            }
            consecutive += 1;
            score += 12 + consecutive * 6;
            if p_idx == 0
                || matches!(
                    path_chars.get(p_idx.saturating_sub(1)),
                    Some('/' | '_' | '-' | '.')
                )
            {
                score += 14;
            }
            if p_idx >= file_name_start {
                score += 10;
            }
            q_idx += 1;
        } else {
            consecutive = 0;
        }
    }

    if q_idx != q_chars.len() {
        return None;
    }

    if rel_path[rel_path.rfind('/').map_or(0, |i| i + 1)..]
        .to_lowercase()
        .contains(&query.trim().to_lowercase())
    {
        score += 40;
    }

    let len_penalty = u32::try_from(path_chars.len().min(120)).unwrap_or(120);
    Some(score.saturating_sub(len_penalty / 2))
}

pub fn make_fuzzy_match(rel_path: String, score: u32) -> FuzzyFileMatch {
    match rel_path.rsplit_once('/') {
        Some((dir, file)) => FuzzyFileMatch {
            file_name: file.to_string(),
            dir_path: dir.to_string(),
            rel_path,
            score,
        },
        None => FuzzyFileMatch {
            file_name: rel_path.clone(),
            dir_path: String::new(),
            rel_path,
            score,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_fuzzy_path_prefers_shorter_empty_and_filename_matches() {
        let short = score_fuzzy_path("src/a.rs", "");
        let long = score_fuzzy_path("src/very/deep/nested/module/file.rs", "");
        assert!(short > long);

        let file_hit = score_fuzzy_path("src/features/terminal/store.ts", "store");
        let dir_only_hit = score_fuzzy_path("src/store/features/terminal/index.ts", "store");
        assert!(file_hit.is_some());
        assert!(dir_only_hit.is_some());
        assert!(file_hit > dir_only_hit);

        assert_eq!(score_fuzzy_path("src/App.tsx", "zzzz"), None);
    }

    #[test]
    fn make_fuzzy_match_splits_nested_and_root_paths() {
        let nested = make_fuzzy_match("src/core/utils.ts".to_string(), 90);
        assert_eq!(nested.dir_path, "src/core");
        assert_eq!(nested.file_name, "utils.ts");
        assert_eq!(nested.score, 90);

        let root = make_fuzzy_match("Cargo.toml".to_string(), 50);
        assert!(root.dir_path.is_empty());
        assert_eq!(root.file_name, "Cargo.toml");
    }
}
