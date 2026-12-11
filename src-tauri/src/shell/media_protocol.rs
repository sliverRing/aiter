use std::fs;
use std::sync::Arc;

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::Manager;

use crate::services::fs_media::{
    parse_range_header, read_file_slice, MediaPreviewRegistry, ParsedByteRange,
    MAX_MEDIA_PREVIEW_BYTES, MAX_RANGE_CHUNK_BYTES,
};
use crate::AppState;

fn empty_status_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Serves range-capable media bytes for an already-authorized token registered by `fs_prepare_media_preview`.
pub fn serve_media_request(
    registry: &MediaPreviewRegistry,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let token = request.uri().path().trim_matches('/');
    let Some(entry) = registry.get(token) else {
        return empty_status_response(StatusCode::NOT_FOUND);
    };
    let Ok(meta) = fs::metadata(&entry.path) else {
        return empty_status_response(StatusCode::NOT_FOUND);
    };
    if !meta.is_file() {
        return empty_status_response(StatusCode::NOT_FOUND);
    }
    let total = meta.len();
    if total > MAX_MEDIA_PREVIEW_BYTES {
        return empty_status_response(StatusCode::PAYLOAD_TOO_LARGE);
    }

    if request.method() == Method::HEAD {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, entry.mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, total.to_string())
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap_or_else(|_| empty_status_response(StatusCode::INTERNAL_SERVER_ERROR));
    }

    if total == 0 {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, entry.mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, "0")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap_or_else(|_| empty_status_response(StatusCode::INTERNAL_SERVER_ERROR));
    }

    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

    let (status, start, end) = if let Some(raw_range) = range_header {
        match parse_range_header(raw_range, total) {
            ParsedByteRange::Inclusive(s, e) => {
                let capped_end = e.min(s.saturating_add(MAX_RANGE_CHUNK_BYTES - 1));
                (StatusCode::PARTIAL_CONTENT, s, capped_end)
            }
            ParsedByteRange::Unsatisfiable => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .header(header::CACHE_CONTROL, "no-store")
                    .body(Vec::new())
                    .unwrap_or_else(|_| empty_status_response(StatusCode::RANGE_NOT_SATISFIABLE));
            }
        }
    } else {
        (StatusCode::OK, 0, total - 1)
    };

    let len = usize::try_from(end.saturating_sub(start).saturating_add(1)).unwrap_or(0);
    let Ok(bytes) = read_file_slice(&entry.path, start, len) else {
        return empty_status_response(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let actual_len = bytes.len();
    let actual_end = if actual_len == 0 {
        start
    } else {
        start + u64::try_from(actual_len - 1).unwrap_or(0)
    };

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, entry.mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, actual_len.to_string())
        .header(header::CACHE_CONTROL, "no-store");
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{actual_end}/{total}"),
        );
    }
    builder
        .body(bytes)
        .unwrap_or_else(|_| empty_status_response(StatusCode::INTERNAL_SERVER_ERROR))
}

pub fn register_media_protocol<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol("aiter-media", |ctx, request, responder| {
        let registry = Arc::clone(&ctx.app_handle().state::<AppState>().media_preview_registry);
        tauri::async_runtime::spawn_blocking(move || {
            let response = serve_media_request(&registry, &request);
            responder.respond(response);
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::MediaPreviewKind;
    use crate::services::fs_media::prepare_media_preview_at_path;
    use tempfile::TempDir;

    #[test]
    fn prepares_and_streams_media_with_http_ranges_and_size_caps() -> Result<(), String> {
        let dir = TempDir::new().map_err(|e| e.to_string())?;
        let video = dir.path().join("clip.mp4");
        fs::write(&video, b"0123456789abcdef").map_err(|e| e.to_string())?;

        let registry = MediaPreviewRegistry::new();
        let prep = prepare_media_preview_at_path(
            &registry,
            video.clone(),
            video.to_string_lossy().to_string(),
            MAX_MEDIA_PREVIEW_BYTES,
        )
        .map_err(|e| e.message)?;
        assert!(!prep.too_large);
        assert_eq!(prep.kind, MediaPreviewKind::Video);
        assert_eq!(prep.mime_type, "video/mp4");
        let url = prep.stream_url.ok_or("missing stream url")?;
        let token = url.rsplit('/').next().ok_or("missing token")?.to_string();

        let req_head = Request::builder()
            .method(Method::HEAD)
            .uri(format!("aiter-media://localhost/{token}"))
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        let resp_head = serve_media_request(&registry, &req_head);
        assert_eq!(resp_head.status(), StatusCode::OK);
        assert_eq!(
            resp_head
                .headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some("16")
        );
        assert_eq!(resp_head.body().as_slice(), b"");

        let req_range = Request::builder()
            .method(Method::GET)
            .uri(format!("aiter-media://localhost/{token}"))
            .header(header::RANGE, "bytes=4-7")
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        let resp_range = serve_media_request(&registry, &req_range);
        assert_eq!(resp_range.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp_range
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes 4-7/16")
        );
        assert_eq!(resp_range.body(), b"4567");

        let req_suffix = Request::builder()
            .method(Method::GET)
            .uri(format!("aiter-media://localhost/{token}"))
            .header(header::RANGE, "bytes=-4")
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        let resp_suffix = serve_media_request(&registry, &req_suffix);
        assert_eq!(resp_suffix.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp_suffix.body(), b"cdef");

        let bad_range_req = Request::builder()
            .method(Method::GET)
            .uri(format!("aiter-media://localhost/{token}"))
            .header(header::RANGE, "bytes=99-120")
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        assert_eq!(
            serve_media_request(&registry, &bad_range_req).status(),
            StatusCode::RANGE_NOT_SATISFIABLE
        );

        let missing_req = Request::builder()
            .method(Method::GET)
            .uri("aiter-media://localhost/non-existent-token")
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        assert_eq!(
            serve_media_request(&registry, &missing_req).status(),
            StatusCode::NOT_FOUND
        );

        let large_prep = prepare_media_preview_at_path(&registry, video, "clip.mp4".to_string(), 8)
            .map_err(|e| e.message)?;
        assert!(large_prep.too_large);
        assert!(large_prep.stream_url.is_none());

        // Large file (> MAX_RANGE_CHUNK_BYTES) without Range header must return 200 OK with full bytes (RFC 9110)
        let big_video = dir.path().join("big.mp4");
        let big_len = usize::try_from(MAX_RANGE_CHUNK_BYTES).unwrap_or(0) + 128;
        fs::write(&big_video, vec![b'x'; big_len]).map_err(|e| e.to_string())?;
        let big_prep = prepare_media_preview_at_path(
            &registry,
            big_video,
            "big.mp4".to_string(),
            MAX_MEDIA_PREVIEW_BYTES,
        )
        .map_err(|e| e.message)?;
        let big_url = big_prep.stream_url.ok_or("missing big stream url")?;
        let big_tok = big_url.rsplit('/').next().ok_or("missing big token")?;
        let full_req = Request::builder()
            .method(Method::GET)
            .uri(format!("aiter-media://localhost/{big_tok}"))
            .body(Vec::new())
            .map_err(|e| e.to_string())?;
        let full_resp = serve_media_request(&registry, &full_req);
        assert_eq!(full_resp.status(), StatusCode::OK);
        assert_eq!(full_resp.body().len(), big_len);
        Ok(())
    }
}
