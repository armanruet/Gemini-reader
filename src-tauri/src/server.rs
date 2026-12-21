use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::ai::{
    estimate_cost_usd, generate_gemini_popover, generate_llama_popover, is_llama_model,
    list_gemini_models, list_llama_models, stream_gemini_chat, stream_llama_chat,
};
use crate::bundle::export_greader_bundle;
use crate::db::{now_ms, AppStore};
use crate::ingest::{
    fetch_readable_webpage, ingest_uploaded_bytes, ingest_webpage_url, FetchedWebpage,
};
use crate::models::{
    AnnotationRecord, AppSettingsPatch, MessageAttachment, MessageRecord, NormalizedRect,
};

#[derive(Clone)]
pub struct ServerState {
    pub store: Arc<AppStore>,
    pub http: reqwest::Client,
    pub ui_dir: PathBuf,
}

fn json_err(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub fn build_router(state: ServerState) -> Router {
    Router::new()
        .route("/api/config", get(api_get_config).post(api_post_config))
        .route("/api/models", get(api_get_models))
        .route(
            "/api/documents",
            get(api_list_documents).post(api_create_document),
        )
        .route(
            "/api/documents/:id",
            get(api_get_document)
                .patch(api_patch_document)
                .delete(api_delete_document),
        )
        .route("/api/documents/:id/file", get(api_get_document_file))
        .route(
            "/api/documents/:id/messages",
            post(api_post_message).delete(api_clear_messages),
        )
        .route("/api/documents/:id/popover", post(api_post_popover))
        .route(
            "/api/documents/:id/annotations",
            post(api_post_annotation).delete(api_delete_annotation),
        )
        .route("/api/documents/:id/bundle", get(api_get_bundle))
        .route("/api/preview-url", post(api_preview_url))
        .route("/api/tts/voices", get(api_tts_voices))
        .route("/api/tts/speak", post(api_tts_speak))
        .route("/api/desktop/save-bundle", post(api_desktop_save_bundle))
        .route("/api/desktop/notify", post(api_desktop_notify))
        .route("/api/desktop/memory", get(api_desktop_memory))
        .fallback(serve_static_ui)
        .layer(DefaultBodyLimit::max(150 * 1024 * 1024))
        .with_state(state)
}

async fn api_get_config(State(st): State<ServerState>) -> Response {
    let configured = st.store.get_api_key().is_some();
    let masked = st.store.get_masked_api_key();
    let settings = st.store.get_app_settings();
    let usage = st.store.get_usage_summary();
    Json(json!({
        "configured": configured,
        "maskedKey": masked,
        "settings": settings,
        "usage": usage,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct ConfigPostBody {
    #[serde(rename = "apiKey")]
    api_key: Option<String>,
    settings: Option<AppSettingsPatch>,
}

async fn api_post_config(
    State(st): State<ServerState>,
    Json(body): Json<ConfigPostBody>,
) -> Response {
    if let Some(raw_key) = body.api_key {
        let trimmed = raw_key.trim();
        if trimmed.len() < 10 {
            return json_err(StatusCode::BAD_REQUEST, "Please provide a valid Gemini API key.");
        }
        if let Err(e) = st.store.save_api_key(trimmed) {
            return json_err(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    }

    let settings = if let Some(patch) = body.settings {
        match st.store.save_app_settings(patch) {
            Ok(s) => s,
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        }
    } else {
        st.store.get_app_settings()
    };

    Json(json!({
        "configured": st.store.get_api_key().is_some(),
        "maskedKey": st.store.get_masked_api_key(),
        "settings": settings,
        "usage": st.store.get_usage_summary(),
    }))
    .into_response()
}

async fn api_get_models(State(st): State<ServerState>) -> Response {
    let api_key = st.store.get_api_key();
    let settings = st.store.get_app_settings();

    let gemini_fut = async {
        if let Some(k) = api_key.as_deref() {
            list_gemini_models(&st.http, k).await
        } else {
            Vec::new()
        }
    };
    let llama_fut = list_llama_models(&st.http, &settings);

    let (mut gemini_models, (llama_models, llama_status)) = tokio::join!(gemini_fut, llama_fut);
    gemini_models.extend(llama_models);

    Json(json!({
        "configured": api_key.is_some(),
        "models": gemini_models,
        "llamaStatus": llama_status,
    }))
    .into_response()
}

async fn api_list_documents(State(st): State<ServerState>) -> Response {
    match st.store.list_documents() {
        Ok(docs) => Json(json!({ "documents": docs })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_create_document(
    State(st): State<ServerState>,
    headers: HeaderMap,
    req: axum::extract::Request,
) -> Response {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if ct.contains("multipart/form-data") {
        let mut multipart = match Multipart::from_request(req, &st).await {
            Ok(m) => m,
            Err(e) => return json_err(StatusCode::BAD_REQUEST, format!("Invalid upload: {e}")),
        };

        while let Ok(Some(field)) = multipart.next_field().await {
            if field.name() == Some("file") {
                let file_name = field.file_name().unwrap_or("Untitled").to_string();
                let field_ct = field.content_type().unwrap_or("").to_string();
                let bytes = match field.bytes().await {
                    Ok(b) => b,
                    Err(e) => {
                        return json_err(
                            StatusCode::BAD_REQUEST,
                            format!("Failed reading uploaded file: {e}"),
                        )
                    }
                };
                return match ingest_uploaded_bytes(&st.store, &file_name, &field_ct, &bytes) {
                    Ok(doc) => (StatusCode::CREATED, Json(json!({ "document": doc }))).into_response(),
                    Err(e) => json_err(StatusCode::BAD_REQUEST, e),
                };
            }
        }
        return json_err(StatusCode::BAD_REQUEST, "No file provided.");
    }

    let body_bytes = match axum::body::to_bytes(req.into_body(), 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return json_err(StatusCode::BAD_REQUEST, "Invalid JSON body."),
    };
    let parsed: Value = match serde_json::from_slice(&body_bytes) {
        Ok(v) => v,
        Err(_) => return json_err(StatusCode::BAD_REQUEST, "Invalid JSON body."),
    };
    let Some(url) = parsed.get("url").and_then(|v| v.as_str()) else {
        return json_err(StatusCode::BAD_REQUEST, "No URL provided.");
    };

    match ingest_webpage_url(&st.store, &st.http, url).await {
        Ok(doc) => (StatusCode::CREATED, Json(json!({ "document": doc }))).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn api_get_document(
    State(st): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    let doc = match st.store.get_document(&id, true) {
        Ok(Some(d)) => d,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Document not found."),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let messages = st.store.list_messages(&id).unwrap_or_default();
    let annotations = st.store.list_annotations(&id).unwrap_or_default();
    Json(json!({
        "document": doc,
        "messages": messages,
        "annotations": annotations,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct PatchDocBody {
    title: Option<String>,
    page_count: Option<i64>,
    content_text: Option<String>,
}

async fn api_patch_document(
    State(st): State<ServerState>,
    Path(id): Path<String>,
    Json(body): Json<PatchDocBody>,
) -> Response {
    let Ok(Some(_)) = st.store.get_document(&id, true) else {
        return json_err(StatusCode::NOT_FOUND, "Document not found.");
    };
    let clean_title = body
        .title
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let clean_pages = body.page_count.filter(|p| *p > 0);
    let _ = st.store.update_document_meta(
        &id,
        clean_title,
        clean_pages,
        body.content_text.as_deref(),
    );
    let updated = st.store.get_document(&id, true).ok().flatten();
    Json(json!({ "document": updated })).into_response()
}

async fn api_delete_document(
    State(st): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    match st.store.delete_document(&id) {
        Ok(Some(deleted)) => {
            st.store.remove_local_file(deleted.file_path.as_deref());
            Json(json!({ "deleted": true })).into_response()
        }
        Ok(None) => json_err(StatusCode::NOT_FOUND, "Document not found."),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_get_document_file(
    State(st): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Ok(Some(doc)) = st.store.get_document(&id, true) else {
        return json_err(StatusCode::NOT_FOUND, "File not found.");
    };
    let Some(rel_path) = doc.file_path.as_deref() else {
        return json_err(StatusCode::NOT_FOUND, "File not found.");
    };
    let Ok(abs_path) = st.store.resolve_local_file(rel_path) else {
        return json_err(StatusCode::NOT_FOUND, "Invalid file path.");
    };
    let Ok(meta) = tokio::fs::metadata(&abs_path).await else {
        return json_err(StatusCode::NOT_FOUND, "Stored file missing.");
    };
    let total_size = meta.len();
    let content_type = if doc.mime_type.is_empty() {
        "application/octet-stream".to_string()
    } else {
        doc.mime_type
    };

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            if let Some((start_s, end_s)) = spec.split_once('-') {
                let start = start_s.parse::<u64>().unwrap_or(0);
                let end = if end_s.is_empty() {
                    total_size.saturating_sub(1)
                } else {
                    end_s
                        .parse::<u64>()
                        .unwrap_or(total_size.saturating_sub(1))
                        .min(total_size.saturating_sub(1))
                };
                if start <= end && end < total_size {
                    let chunk_len = end - start + 1;
                    if let Ok(mut file) = tokio::fs::File::open(&abs_path).await {
                        if file.seek(SeekFrom::Start(start)).await.is_ok() {
                            let limited = file.take(chunk_len);
                            let stream = ReaderStream::new(limited);
                            return Response::builder()
                                .status(StatusCode::PARTIAL_CONTENT)
                                .header(header::CONTENT_TYPE, content_type)
                                .header(
                                    header::CONTENT_RANGE,
                                    format!("bytes {start}-{end}/{total_size}"),
                                )
                                .header(header::ACCEPT_RANGES, "bytes")
                                .header(header::CONTENT_LENGTH, chunk_len.to_string())
                                .header(header::CACHE_CONTROL, "private, max-age=3600")
                                .body(Body::from_stream(stream))
                                .unwrap_or_else(|_| {
                                    StatusCode::INTERNAL_SERVER_ERROR.into_response()
                                });
                        }
                    }
                }
            }
        }
    }

    let Ok(file) = tokio::fs::File::open(&abs_path).await else {
        return json_err(StatusCode::NOT_FOUND, "Unable to open file.");
    };
    let stream = ReaderStream::new(file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total_size.to_string())
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[derive(Deserialize)]
struct ChatPostBody {
    prompt: Option<String>,
    model: Option<String>,
    quote: Option<String>,
    #[serde(rename = "pageNumber")]
    page_number: Option<i64>,
    attachments: Option<Vec<MessageAttachment>>,
}

async fn api_post_message(
    State(st): State<ServerState>,
    Path(id): Path<String>,
    Json(body): Json<ChatPostBody>,
) -> Response {
    let doc = match st.store.get_document(&id, false) {
        Ok(Some(d)) => d,
        _ => return json_err(StatusCode::NOT_FOUND, "Document not found."),
    };

    let raw_prompt = body.prompt.unwrap_or_default().trim().to_string();
    let model = body
        .model
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| "gemini-2.5-flash".to_string());
    let quote = body
        .quote
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty());
    let page_number = body.page_number;
    let attachments: Vec<MessageAttachment> = body
        .attachments
        .unwrap_or_default()
        .into_iter()
        .take(4)
        .collect();

    if raw_prompt.is_empty() && attachments.is_empty() {
        return json_err(
            StatusCode::BAD_REQUEST,
            "Please enter a message or attach a snipped image.",
        );
    }

    let effective_prompt = if raw_prompt.is_empty() {
        "Analyze and explain this visual region from the document in detail.".to_string()
    } else {
        raw_prompt
    };

    let using_llama = is_llama_model(&model);
    let api_key = st.store.get_api_key();
    if !using_llama && api_key.is_none() {
        return json_err(
            StatusCode::BAD_REQUEST,
            "GEMINI_API_KEY is not configured. Add your key in Settings or select a local llama.cpp model.",
        );
    }

    let history = st.store.list_messages(&id).unwrap_or_default();
    let user_msg = MessageRecord {
        id: Uuid::new_v4().to_string(),
        document_id: id.clone(),
        role: "user".to_string(),
        content: effective_prompt.clone(),
        model: Some(model.clone()),
        quote: quote.clone(),
        page_number,
        attachments: attachments.clone(),
        prompt_tokens: 0,
        output_tokens: 0,
        cached_tokens: 0,
        created_at: now_ms(),
    };
    if let Err(e) = st.store.insert_message(&user_msg) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    let (tx, mut rx) = mpsc::channel::<String>(32);
    let store_clone = st.store.clone();
    let http_clone = st.http.clone();

    tokio::spawn(async move {
        let phase = if using_llama {
            "Generating locally via llama.cpp..."
        } else if doc.doc_type == "pdf" && doc.gemini_file_uri.is_none() {
            "Uploading PDF to Gemini..."
        } else {
            "Thinking..."
        };

        let _ = tx
            .send(format!(
                "event: status\ndata: {}\n\n",
                json!({ "phase": phase, "userMessage": user_msg })
            ))
            .await;

        let res = if using_llama {
            let settings = store_clone.get_app_settings();
            stream_llama_chat(
                &http_clone,
                &settings,
                &doc,
                &model,
                &history,
                &effective_prompt,
                quote.as_deref(),
                page_number,
                &attachments,
                &tx,
            )
            .await
            .map(|(text, pt, ot)| (text, pt, ot, 0_i64, 0.0_f64))
        } else {
            stream_gemini_chat(
                &store_clone,
                &http_clone,
                api_key.as_deref().unwrap_or(""),
                &doc,
                &model,
                &history,
                &effective_prompt,
                quote.as_deref(),
                page_number,
                &attachments,
                &tx,
            )
            .await
            .map(|(text, pt, ot, ct)| {
                let cost = estimate_cost_usd(&model, pt, ot, ct);
                (text, pt, ot, ct, cost)
            })
        };

        match res {
            Ok((full_text, pt, ot, ct, cost_usd)) => {
                let assistant_msg = MessageRecord {
                    id: Uuid::new_v4().to_string(),
                    document_id: id.clone(),
                    role: "assistant".to_string(),
                    content: if full_text.is_empty() {
                        "(No text returned by model.)".to_string()
                    } else {
                        full_text
                    },
                    model: Some(model.clone()),
                    quote: None,
                    page_number: None,
                    attachments: Vec::new(),
                    prompt_tokens: pt,
                    output_tokens: ot,
                    cached_tokens: ct,
                    created_at: now_ms(),
                };
                let _ = store_clone.insert_message(&assistant_msg);
                let action = if using_llama {
                    "local_chat"
                } else if !attachments.is_empty() {
                    "snip_chat"
                } else {
                    "chat"
                };
                let _ = store_clone.log_usage(Some(&id), &model, action, pt, ot, ct, cost_usd);
                let summary = store_clone.get_usage_summary();
                let _ = tx
                    .send(format!(
                        "event: done\ndata: {}\n\n",
                        json!({
                            "assistantMessage": assistant_msg,
                            "usageSummary": summary
                        })
                    ))
                    .await;
            }
            Err(err_msg) => {
                let _ = tx
                    .send(format!(
                        "event: error\ndata: {}\n\n",
                        json!({ "error": err_msg })
                    ))
                    .await;
            }
        }
    });

    let stream = futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
        .map(|chunk| Ok::<_, std::convert::Infallible>(axum::body::Bytes::from(chunk)));

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache, no-transform")
        .header(header::CONNECTION, "keep-alive")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

use futures_util::StreamExt as _;

async fn api_clear_messages(
    State(st): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    let _ = st.store.clear_messages(&id);
    Json(json!({ "cleared": true })).into_response()
}

#[derive(Deserialize)]
struct OverrideContext {
    title: Option<String>,
    text: Option<String>,
}

#[derive(Deserialize)]
struct PopoverBody {
    quote: Option<String>,
    action: Option<String>,
    model: Option<String>,
    #[serde(rename = "pageNumber")]
    page_number: Option<i64>,
    #[serde(rename = "overrideContext")]
    override_context: Option<OverrideContext>,
}

async fn api_post_popover(
    State(st): State<ServerState>,
    Path(id): Path<String>,
    Json(body): Json<PopoverBody>,
) -> Response {
    let mut doc = match st.store.get_document(&id, false) {
        Ok(Some(d)) => d,
        _ => return json_err(StatusCode::NOT_FOUND, "Document not found."),
    };

    let quote = body.quote.unwrap_or_default().trim().to_string();
    if quote.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "No passage selected.");
    }

    let action = body.action.as_deref().unwrap_or("explain");
    let task_prompt = match action {
        "simplify" => "Rewrite and simplify the selected passage in plain, everyday language (ELI5 style) without losing accuracy.",
        "define" => "Define the key technical terms or concepts in this selected passage concisely as bullet points.",
        "takeaways" => "Extract the 2-3 most important takeaways or implications from this selected passage.",
        _ => "Explain the selected passage clearly in context of this document in 2-4 concise sentences.",
    };

    let model = body
        .model
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| "gemini-2.5-flash".to_string());

    if let Some(ov) = body.override_context {
        if let Some(ov_text) = ov.text.filter(|t| !t.is_empty()) {
            if let Some(ov_title) = ov.title.filter(|t| !t.is_empty()) {
                doc.title = ov_title;
            }
            doc.doc_type = "webpage".to_string();
            doc.content_text = Some(ov_text);
        }
    }

    if is_llama_model(&model) {
        let settings = st.store.get_app_settings();
        return match generate_llama_popover(
            &st.http,
            &settings,
            &doc,
            &model,
            &quote,
            task_prompt,
            body.page_number,
        )
        .await
        {
            Ok((text, pt, ot)) => {
                let _ = st.store.log_usage(
                    Some(&id),
                    &model,
                    &format!("local_popover_{action}"),
                    pt,
                    ot,
                    0,
                    0.0,
                );
                Json(json!({
                    "text": text,
                    "model": model,
                    "usageSummary": st.store.get_usage_summary(),
                }))
                .into_response()
            }
            Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
    }

    let Some(api_key) = st.store.get_api_key() else {
        return json_err(StatusCode::BAD_REQUEST, "GEMINI_API_KEY is not configured.");
    };

    match generate_gemini_popover(
        &st.store,
        &st.http,
        &api_key,
        &doc,
        &model,
        &quote,
        task_prompt,
        body.page_number,
    )
    .await
    {
        Ok((text, pt, ot, ct)) => {
            let cost = estimate_cost_usd(&model, pt, ot, ct);
            let _ = st.store.log_usage(
                Some(&id),
                &model,
                &format!("popover_{action}"),
                pt,
                ot,
                ct,
                cost,
            );
            Json(json!({
                "text": text,
                "model": model,
                "usageSummary": st.store.get_usage_summary(),
            }))
            .into_response()
        }
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct AnnotationPostBody {
    kind: Option<String>,
    quote: Option<String>,
    note: Option<String>,
    color: Option<String>,
    #[serde(rename = "pageNumber")]
    page_number: Option<i64>,
    rects: Option<Vec<NormalizedRect>>,
}

async fn api_post_annotation(
    State(st): State<ServerState>,
    Path(id): Path<String>,
    Json(body): Json<AnnotationPostBody>,
) -> Response {
    let Ok(Some(_)) = st.store.get_document(&id, true) else {
        return json_err(StatusCode::NOT_FOUND, "Document not found.");
    };

    let kind = match body.kind.as_deref() {
        Some("underline") => "underline",
        Some("rect") => "rect",
        Some("ellipse") => "ellipse",
        Some("arrow") => "arrow",
        _ => "highlight",
    }
    .to_string();

    let color = match body.color.as_deref() {
        Some("emerald") => "emerald",
        Some("sky") => "sky",
        Some("rose") => "rose",
        _ => "amber",
    }
    .to_string();

    let rects = body.rects.unwrap_or_default();
    let default_label = match kind.as_str() {
        "rect" => "Rectangle annotation",
        "ellipse" => "Circle / ellipse annotation",
        "arrow" => "Arrow annotation",
        _ => "",
    };
    let quote = body
        .quote
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty())
        .unwrap_or_else(|| default_label.to_string());

    if quote.is_empty() && rects.is_empty() {
        return json_err(
            StatusCode::BAD_REQUEST,
            "Quote or shape geometry is required.",
        );
    }

    let ann = AnnotationRecord {
        id: Uuid::new_v4().to_string(),
        document_id: id,
        kind,
        quote,
        note: body.note.unwrap_or_default().trim().to_string(),
        color,
        page_number: body.page_number,
        rects,
        created_at: now_ms(),
    };

    match st.store.insert_annotation(&ann) {
        Ok(_) => (StatusCode::CREATED, Json(json!({ "annotation": ann }))).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct DeleteAnnQuery {
    #[serde(rename = "annotationId")]
    annotation_id: Option<String>,
}

async fn api_delete_annotation(
    State(st): State<ServerState>,
    Query(q): Query<DeleteAnnQuery>,
) -> Response {
    let Some(ann_id) = q.annotation_id else {
        return json_err(StatusCode::BAD_REQUEST, "annotationId is required.");
    };
    let _ = st.store.delete_annotation(&ann_id);
    Json(json!({ "deleted": true })).into_response()
}

async fn api_get_bundle(
    State(st): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    match export_greader_bundle(&st.store, &id) {
        Ok((filename, bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            )
            .header(header::CONTENT_LENGTH, bytes.len().to_string())
            .header("X-Bundle-Filename", filename)
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(e) => json_err(StatusCode::NOT_FOUND, e),
    }
}

#[derive(Deserialize)]
struct PreviewUrlBody {
    url: Option<String>,
}

async fn api_preview_url(
    State(st): State<ServerState>,
    Json(body): Json<PreviewUrlBody>,
) -> Response {
    let Some(url) = body.url.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return json_err(StatusCode::BAD_REQUEST, "URL is required.");
    };

    match fetch_readable_webpage(&st.http, url, false).await {
        Ok(FetchedWebpage::Pdf { url: pdf_url, .. }) => {
            Json(json!({ "isPdf": true, "url": pdf_url })).into_response()
        }
        Ok(FetchedWebpage::Article {
            title,
            source_url,
            content_html,
            content_text,
            byline,
            site_name,
            excerpt,
        }) => Json(json!({
            "isPdf": false,
            "page": {
                "title": title,
                "source_url": source_url,
                "content_html": content_html,
                "content_text": content_text,
                "byline": byline,
                "site_name": site_name,
                "excerpt": excerpt,
            }
        }))
        .into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct SaveBundleBody {
    #[serde(rename = "documentId")]
    document_id: String,
    #[serde(rename = "defaultFilename")]
    default_filename: Option<String>,
}

async fn api_desktop_save_bundle(
    State(st): State<ServerState>,
    Json(body): Json<SaveBundleBody>,
) -> Response {
    let default_name = body
        .default_filename
        .unwrap_or_else(|| "document.greader".to_string());

    let picked = rfd::AsyncFileDialog::new()
        .set_title("Save Portable Bundle (.greader)")
        .set_file_name(&default_name)
        .add_filter("Gemini Reader Bundle", &["greader"])
        .save_file()
        .await;

    let Some(handle) = picked else {
        return Json(json!({ "saved": false, "canceled": true })).into_response();
    };

    let mut target = handle.path().to_path_buf();
    if target.extension().and_then(|e| e.to_str()) != Some("greader") {
        target.set_extension("greader");
    }

    match export_greader_bundle(&st.store, &body.document_id) {
        Ok((_, bytes)) => match tokio::fs::write(&target, bytes).await {
            Ok(_) => Json(json!({
                "saved": true,
                "filePath": target.to_string_lossy()
            }))
            .into_response(),
            Err(e) => Json(json!({
                "saved": false,
                "error": format!("Failed writing bundle: {e}")
            }))
            .into_response(),
        },
        Err(e) => Json(json!({ "saved": false, "error": e })).into_response(),
    }
}

#[derive(Deserialize)]
struct NotifyBody {
    title: Option<String>,
    body: Option<String>,
}

async fn api_desktop_notify(Json(payload): Json<NotifyBody>) -> Response {
    let escape_as = |s: &str| {
        s.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace(['\r', '\n'], " ")
    };
    let title = escape_as(payload.title.as_deref().unwrap_or("Gemini Reader"));
    let body = escape_as(payload.body.as_deref().unwrap_or(""));
    let script = format!("display notification \"{body}\" with title \"{title}\"");
    let _ = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .await;
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct TtsVoicesQuery {
    #[serde(rename = "kokoroUrl")]
    kokoro_url: Option<String>,
}

#[derive(Deserialize)]
struct TtsSpeakBody {
    text: String,
    engine: Option<String>,
    voice: Option<String>,
    speed: Option<f64>,
    #[serde(rename = "kokoroUrl")]
    kokoro_url: Option<String>,
}

fn is_novelty_macos_voice(name: &str) -> bool {
    const NOVELTY: &[&str] = &[
        "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos",
        "Eddy", "Flo", "Fred", "Good News", "Grandma", "Grandpa", "Jester",
        "Junior", "Kathy", "Organ", "Ralph", "Reed", "Rocko", "Sandy",
        "Shelley", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox",
    ];
    NOVELTY.iter().any(|n| name == *n || name.starts_with(&format!("{n} (")))
}

async fn api_tts_voices(
    State(st): State<ServerState>,
    Query(q): Query<TtsVoicesQuery>,
) -> Response {
    let mut voices: Vec<(u8, String, String)> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    if let Ok(out) = Command::new("/usr/bin/say").args(["-v", "?"]).output().await {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let Some((left, _sample)) = line.split_once('#') else { continue };
            let trimmed = left.trim_end();
            let Some(last_space) = trimmed.rfind(char::is_whitespace) else { continue };
            let locale = trimmed[last_space..].trim();
            if !locale.starts_with("en_") {
                continue;
            }
            let name = trimmed[..last_space].trim();
            if name.is_empty() || is_novelty_macos_voice(name) || !seen.insert(name.to_string()) {
                continue;
            }
            let priority = if name.contains("(Premium)") {
                0
            } else if name.contains("(Enhanced)") {
                1
            } else if name.starts_with("Samantha")
                || name.starts_with("Daniel")
                || name.starts_with("Zoe")
                || name.starts_with("Ava")
                || name.starts_with("Karen")
                || name.starts_with("Moira")
            {
                2
            } else {
                3
            };
            voices.push((priority, name.to_string(), locale.to_string()));
        }
    }

    voices.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    let macos_voices: Vec<Value> = voices
        .iter()
        .map(|(prio, name, locale)| {
            let quality = match prio {
                0 => "Premium",
                1 => "Enhanced",
                _ => "Standard",
            };
            json!({
                "id": name,
                "label": name,
                "locale": locale,
                "quality": quality,
            })
        })
        .collect();

    let default_macos = voices
        .first()
        .map(|v| v.1.clone())
        .unwrap_or_else(|| "Samantha".to_string());

    let kokoro_url = q
        .kokoro_url
        .unwrap_or_else(|| "http://127.0.0.1:8880".to_string())
        .trim()
        .trim_end_matches('/')
        .to_string();

    let mut kokoro_connected = false;
    if !kokoro_url.is_empty() {
        for path in ["/v1/audio/voices", "/health", "/v1/models"] {
            let probe = format!("{kokoro_url}{path}");
            if let Ok(resp) = st
                .http
                .get(&probe)
                .timeout(std::time::Duration::from_millis(1200))
                .send()
                .await
            {
                if resp.status().is_success() {
                    kokoro_connected = true;
                    break;
                }
            }
        }
    }

    Json(json!({
        "macosVoices": macos_voices,
        "defaultMacosVoice": default_macos,
        "kokoroConnected": kokoro_connected,
        "kokoroUrl": kokoro_url,
    }))
    .into_response()
}

async fn api_tts_speak(
    State(st): State<ServerState>,
    Json(body): Json<TtsSpeakBody>,
) -> Response {
    // Strip NUL bytes and control characters (common in PDF.js ToUnicode glyph extractions)
    let clean_text: String = body
        .text
        .chars()
        .filter(|&c| c != '\0' && (!c.is_control() || c == '\n' || c == '\t' || c == ' '))
        .collect();
    let text = clean_text.trim();
    if text.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "Text is required for TTS.");
    }
    let engine = body.engine.as_deref().unwrap_or("macos");
    let speed = body.speed.unwrap_or(1.0).clamp(0.5, 2.5);

    if engine == "kokoro" {
        let base_url = body
            .kokoro_url
            .unwrap_or_else(|| "http://127.0.0.1:8880".to_string())
            .trim()
            .trim_end_matches('/')
            .to_string();
        let voice = body.voice.unwrap_or_else(|| "af_heart".to_string());
        let endpoint = format!("{base_url}/v1/audio/speech");

        let resp = match st
            .http
            .post(&endpoint)
            .timeout(std::time::Duration::from_secs(45))
            .json(&json!({
                "model": "kokoro",
                "input": text,
                "voice": voice,
                "speed": speed,
                "response_format": "wav",
            }))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => {
                return json_err(
                    StatusCode::SERVICE_UNAVAILABLE,
                    format!(
                        "Local Kokoro server not reachable at {base_url}. Start Kokoro-FastAPI or mlx-audio, or switch to Native macOS voice (0 MB RAM)."
                    ),
                );
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            return json_err(
                StatusCode::BAD_GATEWAY,
                format!("Kokoro server returned {status}: {err_text}"),
            );
        }

        let content_type = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("audio/wav")
            .to_string();

        let bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(e) => return json_err(StatusCode::BAD_GATEWAY, format!("Failed reading audio: {e}")),
        };

        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Default: Native macOS speech synthesis via /usr/bin/say (0 MB RAM in app & WebKit).
    // Pass text via a temporary UTF-8 file (`-f`) so NUL bytes or special characters never fail execve.
    let voice: String = body
        .voice
        .unwrap_or_default()
        .chars()
        .filter(|&c| c != '\0' && !c.is_control())
        .collect();
    let voice = if voice.trim().is_empty() {
        "Samantha".to_string()
    } else {
        voice.trim().to_string()
    };
    let wpm = (180.0 * speed).round().clamp(90.0, 360.0) as u32;
    let req_id = uuid::Uuid::new_v4();
    let tmp_txt = std::env::temp_dir().join(format!("greader-tts-{req_id}.txt"));
    let tmp_path = std::env::temp_dir().join(format!("greader-tts-{req_id}.wav"));

    if let Err(e) = tokio::fs::write(&tmp_txt, text.as_bytes()).await {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, format!("Failed preparing TTS input: {e}"));
    }

    // Serialize /usr/bin/say invocations so two Premium neural voice processes never overlap in RAM
    static SAY_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    let _say_guard = SAY_LOCK.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;

    let output = Command::new("/usr/bin/say")
        .arg("-v")
        .arg(&voice)
        .arg("-r")
        .arg(wpm.to_string())
        .arg("--file-format=WAVE")
        .arg("--data-format=LEI16@22050")
        .arg("-f")
        .arg(&tmp_txt)
        .arg("-o")
        .arg(&tmp_path)
        .output()
        .await;

    drop(_say_guard);
    let _ = tokio::fs::remove_file(&tmp_txt).await;

    let ok = match output {
        Ok(o) => o.status.success(),
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return json_err(StatusCode::INTERNAL_SERVER_ERROR, format!("macOS say failed: {e}"));
        }
    };

    let wav_bytes = tokio::fs::read(&tmp_path).await;
    let _ = tokio::fs::remove_file(&tmp_path).await;

    if !ok {
        return json_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("macOS voice '{voice}' failed to synthesize audio."),
        );
    }

    match wav_bytes {
        Ok(bytes) if bytes.len() > 64 => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "audio/wav")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        _ => json_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "macOS speech synthesis produced empty audio.",
        ),
    }
}

async fn api_desktop_memory() -> Response {
    let pid = std::process::id();
    let mut rust_kb: u64 = 0;
    let mut webkit_kb: u64 = 0;

    // Find all PIDs in Gemini Reader's own macOS LaunchServices coalition (includes WebKit.WebContent,
    // GPU, Networking XPC helpers), scoping strictly to our bundleID so terminal launches don't overcount.
    let mut coalition_pids = std::collections::HashSet::<u32>::new();
    if let Ok(ls_out) = Command::new("/usr/bin/lsappinfo").arg("list").output().await {
        let ls_text = String::from_utf8_lossy(&ls_out.stdout);
        let needle_pid = format!("pid = {pid} ");
        let mut in_our_app = false;
        for line in ls_text.lines() {
            if line.contains("bundleID=\"com.geminireader.app\"") {
                in_our_app = true;
                continue;
            }
            if in_our_app {
                if line.contains("bundleID=") && !line.contains("com.geminireader.app") {
                    in_our_app = false;
                    continue;
                }
                if line.contains("pid = ") && !line.contains(&needle_pid) {
                    in_our_app = false;
                    continue;
                }
                if line.contains("coalition:") {
                    if let (Some(start), Some(end)) = (line.find('{'), line.find('}')) {
                        for tok in line[start + 1..end].split_whitespace() {
                            if let Ok(cpid) = tok.parse::<u32>() {
                                coalition_pids.insert(cpid);
                            }
                        }
                    }
                    break;
                }
            }
        }
    }

    if let Ok(out) = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid=,rss=,comm="])
        .output()
        .await
    {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let mut parts = line.split_whitespace();
            let Some(p_str) = parts.next() else { continue };
            let Some(pp_str) = parts.next() else { continue };
            let Some(rss_str) = parts.next() else { continue };
            let comm = parts.next().unwrap_or("");
            let Ok(p) = p_str.parse::<u32>() else { continue };
            let Ok(pp) = pp_str.parse::<u32>() else { continue };
            let Ok(rss) = rss_str.parse::<u64>() else { continue };
            if p == pid {
                rust_kb = rss;
            } else if coalition_pids.contains(&p) || pp == pid {
                // Skip transient helper commands spawned by our own backend (ps, say, lsappinfo, osascript)
                if comm.ends_with("/ps")
                    || comm == "ps"
                    || comm.ends_with("/say")
                    || comm == "say"
                    || comm.ends_with("/lsappinfo")
                    || comm.ends_with("/osascript")
                {
                    continue;
                }
                webkit_kb += rss;
            }
        }
    }

    let rust_mb = (rust_kb as f64 / 1024.0).round() as u64;
    let webkit_mb = (webkit_kb as f64 / 1024.0).round() as u64;
    let total_mb = rust_mb + webkit_mb;

    Json(json!({
        "electronMb": total_mb,
        "rendererMb": webkit_mb,
        "serverMb": rust_mb,
        "totalMb": total_mb,
    }))
    .into_response()
}

fn mime_for_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "wasm" => "application/wasm",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "bcmap" | "pfb" => "application/octet-stream",
        _ => "application/octet-stream",
    }
}

async fn serve_static_ui(State(st): State<ServerState>, uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    if raw_path.starts_with("api/") || raw_path == "api" {
        return json_err(StatusCode::NOT_FOUND, "API route not found.");
    }
    let rel = if raw_path.is_empty() {
        "index.html"
    } else if raw_path.contains("..") {
        return StatusCode::FORBIDDEN.into_response();
    } else {
        raw_path
    };

    let mut target = st.ui_dir.join(rel);
    if target.is_dir() {
        target = target.join("index.html");
    }
    if !target.exists() {
        target = st.ui_dir.join("index.html");
    }

    let Ok(file) = tokio::fs::File::open(&target).await else {
        return (StatusCode::NOT_FOUND, "UI bundle not found").into_response();
    };
    let mime = mime_for_path(&target);
    let cache = if rel.starts_with("_next/static/") || rel.starts_with("pdfjs/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache)
        .body(Body::from_stream(ReaderStream::new(file)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
