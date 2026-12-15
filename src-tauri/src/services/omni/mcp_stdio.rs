use super::{
    build_jsonrpc_result, execute_mcp_method, negotiate_protocol_version, request_id_key, AppError,
    DbManager, ErrorCode, McpProfile, OmniCallContext, OMNI_TOOL_NAMES,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

const MAX_CONCURRENT_MCP_WORKERS: usize = 16;

struct WorkerPoolState {
    active: Mutex<usize>,
    cv: Condvar,
}

impl WorkerPoolState {
    fn new() -> Self {
        Self {
            active: Mutex::new(0),
            cv: Condvar::new(),
        }
    }

    fn try_acquire(&self) -> bool {
        let Ok(mut guard) = self.active.lock() else {
            return false;
        };
        if *guard >= MAX_CONCURRENT_MCP_WORKERS {
            return false;
        }
        *guard += 1;
        true
    }

    fn release(&self) {
        if let Ok(mut guard) = self.active.lock() {
            *guard = guard.saturating_sub(1);
            self.cv.notify_all();
        }
    }

    fn wait_idle_up_to(&self, timeout: Duration) {
        let Ok(mut guard) = self.active.lock() else {
            return;
        };
        let deadline = std::time::Instant::now() + timeout;
        while *guard > 0 {
            let rem = deadline.saturating_duration_since(std::time::Instant::now());
            if rem.is_zero() {
                break;
            }
            let Ok((next, wait_res)) = self.cv.wait_timeout(guard, rem) else {
                break;
            };
            guard = next;
            if wait_res.timed_out() && *guard > 0 {
                break;
            }
        }
    }
}

fn write_jsonrpc_line(
    writer: &Mutex<Box<dyn Write + Send>>,
    payload: &Value,
) -> Result<(), AppError> {
    let serialized = serde_json::to_string(payload)
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
    let mut guard = writer
        .lock()
        .map_err(|_| AppError::new(ErrorCode::InternalError, "stdout writer lock poisoned"))?;
    writeln!(guard, "{serialized}")
        .and_then(|()| guard.flush())
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))
}

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

// One completion per input item, including notifications and cancelled calls.
// The last completion emits the nonempty JSON-RPC response array.
struct Batch {
    remaining: usize,
    responses: Vec<Value>,
}
type BatchRef = Arc<Mutex<Batch>>;

fn finish(
    writer: &Writer,
    batch: Option<&BatchRef>,
    response: Option<Value>,
) -> Result<(), AppError> {
    let response = if let Some(batch) = batch {
        let mut state = batch
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Batch lock poisoned"))?;
        state.responses.extend(response);
        state.remaining -= 1;
        if state.remaining != 0 || state.responses.is_empty() {
            return Ok(());
        }
        Value::Array(std::mem::take(&mut state.responses))
    } else if let Some(value) = response {
        value
    } else {
        return Ok(());
    };
    write_jsonrpc_line(writer, &response)
}

struct Pending {
    cancelled: Arc<AtomicBool>,
    forward: bool,
}

struct StdioRuntime<F> {
    mgr: Arc<DbManager>,
    scope: Arc<McpProfile>,
    call_ctx: Arc<OmniCallContext>,
    caller: Arc<F>,
    writer: Writer,
    in_flight: Mutex<HashMap<String, Pending>>,
    pool: WorkerPoolState,
    session_tag: String,
    cancel_tx: mpsc::SyncSender<String>,
}

impl<F> StdioRuntime<F>
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String> + Send + Sync + 'static,
{
    fn external_id(&self, key: &str) -> String {
        format!("mcp:{}:{key}", self.session_tag)
    }

    fn cancel(&self, params: &Value) {
        let Some(id) = params.get("requestId") else {
            return;
        };
        let key = request_id_key(id);
        let Ok(map) = self.in_flight.lock() else {
            return;
        };
        let Some(pending) = map.get(&key) else {
            return;
        };
        self.cancel_pending(&key, pending);
    }

    fn cancel_pending(&self, key: &str, pending: &Pending) {
        if !pending.cancelled.swap(true, Ordering::AcqRel) && pending.forward {
            // Best effort: local suppression does not depend on control-channel capacity.
            let _ = self.cancel_tx.try_send(self.external_id(key));
        }
    }

    fn read_requests(self: &Arc<Self>, reader: impl BufRead) -> Result<(), AppError> {
        let mut allow_batches = false;
        for line_res in reader.lines() {
            let line =
                line_res.map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let req: Value = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(e) => {
                    let err = json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {e}") }
                    });
                    write_jsonrpc_line(&self.writer, &err)?;
                    continue;
                }
            };

            if let Some(items) = req.as_array() {
                if !allow_batches || items.is_empty() {
                    write_jsonrpc_line(
                        &self.writer,
                        &build_jsonrpc_result(
                            &Value::Null,
                            Err((-32600, "Unexpected or empty JSON-RPC batch".into())),
                        ),
                    )?;
                    continue;
                }
                let batch = Arc::new(Mutex::new(Batch {
                    remaining: items.len(),
                    responses: Vec::new(),
                }));
                for item in items {
                    self.dispatch(item, Some(&batch))?;
                }
            } else {
                if req["method"] == "initialize" && req.get("id").is_some() {
                    allow_batches = negotiate_protocol_version(&req["params"]) == "2025-03-26";
                }
                self.dispatch(&req, None)?;
            }
        }
        Ok(())
    }

    fn dispatch(self: &Arc<Self>, req: &Value, batch: Option<&BatchRef>) -> Result<(), AppError> {
        let Some(method) = req.get("method").and_then(Value::as_str) else {
            return finish(
                &self.writer,
                batch,
                Some(build_jsonrpc_result(
                    &Value::Null,
                    Err((-32600, "Invalid Request".into())),
                )),
            );
        };
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
        let Some(id) = req.get("id") else {
            if method == "notifications/cancelled" {
                self.cancel(&params);
            }
            return finish(&self.writer, batch, None);
        };
        let needs_context = self.call_ctx.require_aiter_context
            && self.call_ctx.caller_pane_id.is_none()
            && self.call_ctx.caller_window.is_none();
        if !matches!(method, "tools/call" | "resources/read")
            && (!needs_context || method == "ping")
        {
            let result = execute_mcp_method(
                &self.mgr,
                &self.scope,
                &self.call_ctx,
                &*self.caller,
                method,
                &params,
                id,
            );
            return finish(&self.writer, batch, Some(build_jsonrpc_result(id, result)));
        }

        let key = request_id_key(id);
        let cancelled = Arc::new(AtomicBool::new(false));
        let forward = self.scope.omni
            && (method == "resources/read"
                || (method == "tools/call"
                    && params
                        .get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|name| OMNI_TOOL_NAMES.contains(&name))));
        {
            let mut pending = self
                .in_flight
                .lock()
                .map_err(|_| AppError::new(ErrorCode::InternalError, "Request lock poisoned"))?;
            let error = if pending.contains_key(&key) {
                Some((-32600, "Duplicate active request ID".to_string()))
            } else if !self.pool.try_acquire() {
                Some((
                    -32000,
                    format!("MCP worker limit ({MAX_CONCURRENT_MCP_WORKERS}) reached"),
                ))
            } else {
                None
            };
            if let Some(err) = error {
                drop(pending);
                return finish(
                    &self.writer,
                    batch,
                    Some(build_jsonrpc_result(id, Err(err))),
                );
            }
            pending.insert(
                key.clone(),
                Pending {
                    cancelled: Arc::clone(&cancelled),
                    forward,
                },
            );
        }

        let rt = Arc::clone(self);
        let method = method.to_owned();
        let id = id.clone();
        let batch = batch.cloned();
        thread::spawn(move || {
            let mut ctx = (*rt.call_ctx).clone();
            ctx.mcp_request_id = Some(rt.external_id(&key));
            let result = (!cancelled.load(Ordering::Acquire)).then(|| {
                execute_mcp_method(&rt.mgr, &rt.scope, &ctx, &*rt.caller, &method, &params, &id)
            });
            if let Ok(mut map) = rt.in_flight.lock() {
                map.remove(&key);
            }
            let response = result
                .filter(|_| !cancelled.load(Ordering::Acquire))
                .map(|result| build_jsonrpc_result(&id, result));
            let _ = finish(&rt.writer, batch.as_ref(), response);
            rt.pool.release();
        });
        Ok(())
    }
}

pub fn run_unified_stdio_server_with_io<R, W, F>(
    mgr: &Arc<DbManager>,
    scope: &Arc<McpProfile>,
    call_ctx: &Arc<OmniCallContext>,
    omni_caller: F,
    reader: R,
    writer: W,
) -> Result<(), AppError>
where
    R: BufRead,
    W: Write + Send + 'static,
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String> + Send + Sync + 'static,
{
    let caller = Arc::new(omni_caller);
    let (cancel_tx, cancel_rx) = mpsc::sync_channel::<String>(MAX_CONCURRENT_MCP_WORKERS);
    if scope.omni {
        let control = Arc::clone(&caller);
        let ctx = Arc::clone(call_ctx);
        thread::spawn(move || {
            for external_id in cancel_rx {
                let _ = control(
                    "omni_cancel_request",
                    json!({"externalRequestId":external_id}),
                    &ctx,
                );
            }
        });
    }
    let rt = Arc::new(StdioRuntime {
        mgr: Arc::clone(mgr),
        scope: Arc::clone(scope),
        call_ctx: Arc::clone(call_ctx),
        caller,
        writer: Arc::new(Mutex::new(Box::new(writer))),
        in_flight: Mutex::new(HashMap::new()),
        pool: WorkerPoolState::new(),
        session_tag: Uuid::new_v4().simple().to_string(),
        cancel_tx,
    });
    let result = rt.read_requests(reader);
    // Allow short requests to drain on EOF. Withdraw pending UI and pane waits
    // while the sidecar and its cancellation channel are still alive.
    rt.pool.wait_idle_up_to(Duration::from_millis(500));
    if let Ok(map) = rt.in_flight.lock() {
        for (key, pending) in map.iter() {
            rt.cancel_pending(key, pending);
        }
    }
    rt.pool.wait_idle_up_to(Duration::from_secs(2));
    rt.mgr.disconnect_all();
    result
}
