use super::*;

#[test]
fn splits_quoted_include_patterns_and_recognizes_windows_abs() {
    assert_eq!(
        split_ssh_include_patterns(r#""C:\Users\First Last\.ssh\conf.d\*.conf"  extra.conf"#),
        vec![r"C:\Users\First Last\.ssh\conf.d\*.conf", "extra.conf"]
    );
    assert!(is_abs_include_pattern(r"C:\Users\Alice\.ssh\extra.conf"));
    assert!(is_abs_include_pattern(r"\\server\share\ssh.conf"));
    assert!(!is_abs_include_pattern(r"conf.d\*.conf"));
}
