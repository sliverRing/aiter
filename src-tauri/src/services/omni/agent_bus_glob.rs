pub(super) fn normalize_glob_segments(raw: &str) -> Vec<String> {
    let replaced = raw.trim().replace('\\', "/");
    let trimmed = replaced.trim_start_matches("./").trim_start_matches('/');
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed == "*" {
        return vec!["**".to_string()];
    }
    let has_trailing_slash = trimmed.ends_with('/');
    let mut segs: Vec<String> = Vec::new();
    for seg in trimmed.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if segs.last().is_some_and(|last| last != ".." && last != "**") {
                    segs.pop();
                } else if segs.last().map(String::as_str) != Some("**") {
                    segs.push("..".to_string());
                }
            }
            _ => segs.push(seg.to_string()),
        }
    }
    if has_trailing_slash && segs.last().map(String::as_str) != Some("**") {
        segs.push("**".to_string());
    }
    segs
}

fn char_match(c1: char, c2: char) -> bool {
    if c1 == '?' || c2 == '?' {
        return true;
    }
    if cfg!(any(target_os = "windows", target_os = "macos")) {
        c1.to_lowercase().eq(c2.to_lowercase())
    } else {
        c1 == c2
    }
}

pub(crate) fn atom_globs_overlap(a: &str, b: &str) -> bool {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let (m, n) = (ac.len(), bc.len());
    let mut dp = vec![vec![false; n + 1]; m + 1];
    dp[0][0] = true;
    for i in 0..=m {
        for j in 0..=n {
            if !dp[i][j] {
                continue;
            }
            if i < m && ac[i] == '*' {
                dp[i + 1][j] = true;
                if j < n {
                    dp[i][j + 1] = true;
                }
            }
            if j < n && bc[j] == '*' {
                dp[i][j + 1] = true;
                if i < m {
                    dp[i + 1][j] = true;
                }
            }
            if i < m && j < n && (ac[i] == '*' || bc[j] == '*' || char_match(ac[i], bc[j])) {
                dp[i + 1][j + 1] = true;
            }
        }
    }
    dp[m][n]
}

#[must_use]
pub fn globs_overlap(raw_a: &str, raw_b: &str) -> bool {
    let a = normalize_glob_segments(raw_a);
    let b = normalize_glob_segments(raw_b);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let (m, n) = (a.len(), b.len());
    let mut dp = vec![vec![false; n + 1]; m + 1];
    dp[0][0] = true;
    for i in 0..=m {
        for j in 0..=n {
            if !dp[i][j] {
                continue;
            }
            if i < m && a[i] == "**" {
                dp[i + 1][j] = true;
                if j < n {
                    dp[i][j + 1] = true;
                }
            }
            if j < n && b[j] == "**" {
                dp[i][j + 1] = true;
                if i < m {
                    dp[i + 1][j] = true;
                }
            }
            if i < m && j < n && atom_globs_overlap(&a[i], &b[j]) {
                dp[i + 1][j + 1] = true;
            }
        }
    }
    dp[m][n]
}
