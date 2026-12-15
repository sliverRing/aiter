use std::time::Duration;

use crate::contracts::{OmniDialogueReplyRequest, OmniReviewLineComment, OmniReviewReplyRequest};

use super::dialogue::OmniDialogueBroker;

#[test]
fn ask_roundtrip_and_session_grant_cache() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx = broker
        .register_ask_with_scope("req-1", "main", Some("l2:cross_window"))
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
        .register_ask_with_scope("grant-1", "main", Some("l2:destructive_pane"))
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

#[test]
fn forged_grant_scope_and_wrong_window_reply_are_rejected() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let rx = broker
        .register_ask_with_scope("gate-1", "main", Some("l2:git_worktree_create"))
        .map_err(|err| format!("{err:?}"))?;

    let wrong_win = broker.resolve_ask_from_window(
        "other-win",
        OmniDialogueReplyRequest {
            request_id: "gate-1".to_string(),
            approved: true,
            grant_for_session: true,
            grant_scope: Some("l2:shell_exec".to_string()),
            ..Default::default()
        },
    );
    assert!(wrong_win.is_err());
    assert_eq!(broker.pending_count(), 1);

    broker
        .resolve_ask_from_window(
            "main",
            OmniDialogueReplyRequest {
                request_id: "gate-1".to_string(),
                approved: true,
                grant_for_session: true,
                grant_scope: Some("l2:shell_exec".to_string()),
                ..Default::default()
            },
        )
        .map_err(|err| format!("{err:?}"))?;
    let res = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(res.granted_for_session);
    assert!(!broker.has_session_grant("main", "l2:shell_exec"));
    assert!(broker.has_session_grant("main", "l2:git_worktree_create"));

    let rx_l0 = broker
        .register_ask("ask-l0", "main")
        .map_err(|err| format!("{err:?}"))?;
    broker
        .resolve_ask_from_window(
            "main",
            OmniDialogueReplyRequest {
                request_id: "ask-l0".to_string(),
                approved: true,
                grant_for_session: true,
                grant_scope: Some("l2:shell_exec".to_string()),
                ..Default::default()
            },
        )
        .map_err(|err| format!("{err:?}"))?;
    let l0_res = rx_l0
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(!l0_res.granted_for_session);
    assert!(!broker.has_session_grant("main", "l2:shell_exec"));
    Ok(())
}

#[test]
fn cancel_window_clears_external_id_mappings_and_cancel_returns_window() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    let _rx = broker
        .register_ask("ask-ext-1", "main")
        .map_err(|err| format!("{err:?}"))?;
    broker.bind_external_id("mcp:ext:1", "ask-ext-1");
    assert_eq!(broker.cancel_window("main"), 1);
    assert_eq!(
        broker.cancel_by_external_id_with_target("mcp:ext:1"),
        None,
        "cancel_window must purge external_to_internal mappings"
    );

    let rx2 = broker
        .register_review("rev-ext-2", "proj-b")
        .map_err(|err| format!("{err:?}"))?;
    broker.bind_external_id("mcp:ext:2", "rev-ext-2");
    assert_eq!(
        broker.cancel_by_external_id_with_target("mcp:ext:2"),
        Some((Some("proj-b".to_string()), "rev-ext-2".to_string(), true))
    );
    let rev = rx2
        .recv_timeout(Duration::from_secs(1))
        .map_err(|err| err.to_string())?;
    assert!(rev.cancelled);
    Ok(())
}

#[test]
fn cancelled_answers_discard_content_and_never_grant() -> Result<(), String> {
    use crate::contracts::{OmniAttachmentScope, OmniDialogueAttachment};
    let broker = OmniDialogueBroker::new();
    for cancelled in [true, false] {
        let rx = broker
            .register_ask_with_scope("draft", "main", Some("scope"))
            .map_err(|err| format!("{err:?}"))?;
        broker
            .resolve_ask(OmniDialogueReplyRequest {
                request_id: "draft".into(),
                approved: cancelled,
                cancelled,
                grant_for_session: true,
                text: Some("  first\nsecond  ".into()),
                attachments: vec![OmniDialogueAttachment {
                    scope: OmniAttachmentScope::Project,
                    path: "README.md".into(),
                    start_line: Some(3),
                    end_line: Some(5),
                }],
                selected_option_id: cancelled.then(|| "allow".into()),
                ..Default::default()
            })
            .map_err(|err| format!("{err:?}"))?;
        let received = rx
            .recv_timeout(Duration::from_secs(1))
            .map_err(|err| err.to_string())?;
        assert_eq!(received.cancelled, cancelled);
        assert!(!received.approved);
        assert!(!received.granted_for_session);
        assert!(!broker.has_session_grant("main", "scope"));
        assert!(received.selected_option_id.is_none());
        assert_eq!(received.selected_option_ids, Vec::<String>::new());
        if cancelled {
            assert!(received.attachments.is_empty());
            assert!(received.text.is_none());
        } else {
            assert_eq!(received.text.as_deref(), Some("  first\nsecond  "));
            assert_eq!(received.attachments.len(), 1);
            let value = serde_json::to_value(received).map_err(|err| err.to_string())?;
            assert_eq!(value["attachments"][0]["scope"], "project");
            assert_eq!(value["attachments"][0]["startLine"], 3);
            assert_eq!(value["attachments"][0]["endLine"], 5);
        }
    }
    Ok(())
}

#[test]
fn expired_receiver_does_not_cache_grants() -> Result<(), String> {
    let broker = OmniDialogueBroker::new();
    drop(
        broker
            .register_ask_with_scope("gone", "main", Some("scope"))
            .map_err(|err| format!("{err:?}"))?,
    );
    assert!(broker
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: "gone".into(),
            approved: true,
            grant_for_session: true,
            ..Default::default()
        })
        .is_err());
    assert!(!broker.has_session_grant("main", "scope"));
    Ok(())
}
