use std::time::Duration;

use crate::contracts::{OmniDialogueReplyRequest, OmniReviewLineComment, OmniReviewReplyRequest};

use super::dialogue::OmniDialogueBroker;

#[test]
fn ask_roundtrip_and_session_grant_cache() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx = broker
        .register_ask("req-1", "main")
        .map_err(|err| format!("{err:?}"))?;

    assert_eq!(broker.pending_count(), 1);

    broker
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: "req-1".to_string(),
            approved: true,
            selected_option_id: Some("allow".to_string()),
            text: Some("go ahead".to_string()),
            grant_for_session: true,
            grant_scope: Some("l2:cross_window".to_string()),
            ..Default::default()
        })
        .map_err(|err| format!("{err:?}"))?;

    let result = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(result.approved);
    assert_eq!(result.selected_option_id.as_deref(), Some("allow"));
    assert_eq!(result.selected_option_ids, vec!["allow".to_string()]);
    assert_eq!(result.text.as_deref(), Some("go ahead"));
    assert!(result.granted_for_session);
    assert!(!result.cancelled);
    assert!(!result.timed_out);
    assert!(broker.has_session_grant("main", "l2:cross_window"));
    assert!(!broker.has_session_grant("other", "l2:cross_window"));
    assert_eq!(broker.pending_count(), 0);
    Ok(())
}

#[test]
fn review_roundtrip_carries_line_comments() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx = broker
        .register_review("rev-1", "main")
        .map_err(|err| format!("{err:?}"))?;

    broker
        .resolve_review(OmniReviewReplyRequest {
            request_id: "rev-1".to_string(),
            approved: false,
            summary_comment: Some("needs error handling".to_string()),
            line_comments: vec![OmniReviewLineComment {
                file_path: None,
                line: 42,
                side: "new".to_string(),
                comment: "check empty input".to_string(),
            }],
        })
        .map_err(|err| format!("{err:?}"))?;

    let result = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(!result.approved);
    assert_eq!(
        result.summary_comment.as_deref(),
        Some("needs error handling")
    );
    assert_eq!(result.line_comments.len(), 1);
    assert_eq!(result.line_comments[0].line, 42);
    Ok(())
}

#[test]
fn cancel_window_only_cancels_target_window_and_clears_grant() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx_grant = broker
        .register_ask("grant-1", "main")
        .map_err(|err| format!("{err:?}"))?;
    broker
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: "grant-1".to_string(),
            approved: true,
            selected_option_id: None,
            text: None,
            grant_for_session: true,
            grant_scope: Some("l2:destructive_pane".to_string()),
            ..Default::default()
        })
        .map_err(|err| format!("{err:?}"))?;
    let _ = rx_grant
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(broker.has_session_grant("main", "l2:destructive_pane"));

    let rx_main = broker
        .register_ask("ask-main", "main")
        .map_err(|err| format!("{err:?}"))?;
    let rx_other = broker
        .register_review("rev-other", "second")
        .map_err(|err| format!("{err:?}"))?;

    let cancelled = broker.cancel_window("main");
    assert_eq!(cancelled, 1);
    assert!(!broker.has_session_grant("main", "l2:destructive_pane"));

    let main_res = rx_main
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(main_res.cancelled);
    assert!(!main_res.approved);

    assert_eq!(broker.pending_count(), 1);
    let cancelled_all = broker.cancel_all();
    assert_eq!(cancelled_all, 1);
    let other_res = rx_other
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(other_res.cancelled);
    Ok(())
}

#[test]
fn missing_request_returns_error_and_timeout_cleanup_is_safe() {
    let broker = OmniDialogueBroker::new();
    let err = broker.resolve_ask(OmniDialogueReplyRequest {
        request_id: "missing".to_string(),
        ..Default::default()
    });
    assert!(err.is_err());

    broker.finish_ask_timeout("missing");
    broker.finish_review_timeout("missing");
}

#[test]
fn ask_multi_select_normalizes_selected_option_ids() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx = broker
        .register_ask("multi-1", "main")
        .map_err(|err| format!("{err:?}"))?;
    broker
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: "multi-1".to_string(),
            approved: true,
            selected_option_id: None,
            selected_option_ids: vec![" opt-a ".to_string(), String::new(), "opt-b".to_string()],
            ..Default::default()
        })
        .map_err(|err| format!("{err:?}"))?;
    let res = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert_eq!(
        res.selected_option_ids,
        vec!["opt-a".to_string(), "opt-b".to_string()]
    );
    assert_eq!(res.selected_option_id.as_deref(), Some("opt-a"));
    Ok(())
}
