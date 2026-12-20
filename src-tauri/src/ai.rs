use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;

use crate::db::{now_ms, AppStore};
use crate::models::{
    AppSettings, DocumentRecord, LlamaStatus, MessageAttachment, MessageRecord, ModelInfo,
};

const GEMINI_BASE: &str = "https://generativelanguage.googleapis.com";
const FORTY_SIX_HOURS_MS: i64 = 46 * 60 * 60 * 1000;
pub const LLAMA_PREFIX: &str = "llama::";

pub fn is_llama_model(model: &str) -> bool {
    model.starts_with(LLAMA_PREFIX)
}

pub fn strip_llama_prefix(model: &str) -> &str {
    model.strip_prefix(LLAMA_PREFIX).unwrap_or(model)
}

pub fn estimate_cost_usd(
    model: &str,
    prompt_tokens: i64,
    output_tokens: i64,
    cached_tokens: i64,
) -> f64 {
    let lower = model.to_lowercase();
    let is_pro = lower.contains("pro");
    let is_lite = lower.contains("lite");

    let input_per_m = if is_pro {
        1.25
    } else if is_lite {
        0.10
    } else {
        0.30
    };
    let cached_per_m = if is_pro {
        0.31
    } else if is_lite {
        0.025
    } else {
        0.075
    };
    let output_per_m = if is_pro {
        10.0
    } else if is_lite {
        0.40
    } else {
        2.50
    };

    let billable_prompt = (prompt_tokens - cached_tokens).max(0) as f64;
    (billable_prompt / 1_000_000.0) * input_per_m
        + (cached_tokens as f64 / 1_000_000.0) * cached_per_m
        + (output_tokens as f64 / 1_000_000.0) * output_per_m
}

pub fn build_system_instruction(doc: &DocumentRecord) -> String {
    let citation = if doc.doc_type == "pdf" {
        "When referencing specific passages, charts, tables, or figures, ALWAYS cite the exact page number in brackets like [p. 4] or [p. 12] so the reader can click to jump straight to that page."
    } else {
        "When referencing specific passages, cite the relevant section heading or quote a short phrase so the reader can locate it quickly."
    };

    format!(
        "You are Gemini Reader, an insightful, accurate, multimodal reading companion helping the user read and deeply understand \"{}\".\n\
         You can read both text and visual content (charts, diagrams, formulas, tables, screenshots/snipped regions).\n\
         {}\n\
         Format responses cleanly in Markdown. Use LaTeX math ($...$ inline, $$...$$ display) for equations when helpful.\n\
         Be concise, clear, and honest: if something is not in the document or illegible in a figure, say so instead of guessing.",
        doc.title, citation
    )
}

pub async fn list_gemini_models(http: &reqwest::Client, api_key: &str) -> Vec<ModelInfo> {
    let mut models = Vec::new();
    let url = format!("{GEMINI_BASE}/v1beta/models?pageSize=100");

    if let Ok(resp) = http
        .get(&url)
        .header("x-goog-api-key", api_key)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(arr) = val.get("models").and_then(|m| m.as_array()) {
                for m in arr {
                    let raw_name = m.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let id = raw_name.strip_prefix("models/").unwrap_or(raw_name);
                    let lower = id.to_lowercase();
                    if !lower.starts_with("gemini-") {
                        continue;
                    }
                    if [
                        "embedding",
                        "aqa",
                        "imagen",
                        "veo",
                        "tts",
                        "audio-only",
                        "robotics",
                        "computer-use",
                        "image-generation",
                        "bisociative",
                    ]
                    .iter()
                    .any(|bad| lower.contains(bad))
                    {
                        continue;
                    }

                    if let Some(methods) = m
                        .get("supportedGenerationMethods")
                        .and_then(|v| v.as_array())
                    {
                        if !methods.is_empty()
                            && !methods
                                .iter()
                                .any(|x| x.as_str() == Some("generateContent"))
                        {
                            continue;
                        }
                    }

                    let tier = if lower.contains("pro") {
                        "pro"
                    } else if lower.contains("flash") {
                        "flash"
                    } else {
                        "other"
                    };

                    models.push(ModelInfo {
                        id: id.to_string(),
                        display_name: m
                            .get("displayName")
                            .and_then(|v| v.as_str())
                            .unwrap_or(id)
                            .to_string(),
                        description: m
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        provider: "gemini".to_string(),
                        tier: tier.to_string(),
                        input_token_limit: m.get("inputTokenLimit").and_then(|v| v.as_i64()),
                        output_token_limit: m.get("outputTokenLimit").and_then(|v| v.as_i64()),
                    });
                }
            }
        }
    }

    let score = |item: &ModelInfo| -> i32 {
        let id = item.id.to_lowercase();
        let mut s = if id.contains("2.5-flash") && !id.contains("lite") && !id.contains("preview")
        {
            100
        } else if id.contains('3') && id.contains("flash") {
            95
        } else if id.contains("2.5-pro") && !id.contains("preview") {
            90
        } else if id.contains('3') && id.contains("pro") {
            88
        } else if item.tier == "flash" {
            60
        } else if item.tier == "pro" {
            50
        } else {
            20
        };
        if id.contains("latest") {
            s += 15;
        }
        if id.contains("lite") {
            s -= 5;
        }
        if id.contains("exp") || id.contains("001") || id.contains("002") {
            s -= 12;
        }
        s
    };

    models.sort_by(|a, b| score(b).cmp(&score(a)).then_with(|| a.id.cmp(&b.id)));

    if models.is_empty() {
        return vec![
            ModelInfo {
                id: "gemini-2.5-flash".to_string(),
                display_name: "Gemini 2.5 Flash".to_string(),
                description: "Fast multimodal model ideal for everyday reading and Q&A.".to_string(),
                provider: "gemini".to_string(),
                tier: "flash".to_string(),
                input_token_limit: None,
                output_token_limit: None,
            },
            ModelInfo {
                id: "gemini-2.5-pro".to_string(),
                display_name: "Gemini 2.5 Pro".to_string(),
                description: "Deep reasoning model for complex papers, proofs, and synthesis."
                    .to_string(),
                provider: "gemini".to_string(),
                tier: "pro".to_string(),
                input_token_limit: None,
                output_token_limit: None,
            },
        ];
    }

    models
}

pub async fn list_llama_models(
    http: &reqwest::Client,
    settings: &AppSettings,
) -> (Vec<ModelInfo>, LlamaStatus) {
    let base_url = settings.llama_base_url.trim_end_matches('/').to_string();
    if !settings.llama_enabled {
        return (
            Vec::new(),
            LlamaStatus {
                enabled: false,
                connected: false,
                base_url,
                count: 0,
                error: None,
            },
        );
    }

    let mut req = http
        .get(format!("{base_url}/v1/models"))
        .timeout(Duration::from_millis(2500));
    if !settings.llama_api_key.is_empty() {
        req = req.bearer_auth(&settings.llama_api_key);
    }

    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let mut raw_ids: Vec<String> = Vec::new();
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                            raw_ids.push(id.to_string());
                        }
                    }
                } else if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(id) = item
                            .get("model")
                            .or_else(|| item.get("name"))
                            .and_then(|v| v.as_str())
                        {
                            raw_ids.push(id.to_string());
                        }
                    }
                }
            }
            if raw_ids.is_empty() {
                raw_ids.push("local-model".to_string());
            }

            let models: Vec<ModelInfo> = raw_ids
                .into_iter()
                .map(|raw_id| {
                    let short = raw_id
                        .rsplit('/')
                        .next()
                        .unwrap_or(&raw_id)
                        .trim_end_matches(".gguf")
                        .trim_end_matches(".GGUF");
                    ModelInfo {
                        id: format!("{LLAMA_PREFIX}{raw_id}"),
                        display_name: format!("{short} (Local)"),
                        description: format!("Local llama.cpp model at {base_url}"),
                        provider: "llama".to_string(),
                        tier: "local".to_string(),
                        input_token_limit: None,
                        output_token_limit: None,
                    }
                })
                .collect();

            let count = models.len();
            (
                models,
                LlamaStatus {
                    enabled: true,
                    connected: true,
                    base_url,
                    count,
                    error: None,
                },
            )
        }
        Ok(resp) => {
            let code = resp.status().as_u16();
            (
                Vec::new(),
                LlamaStatus {
                    enabled: true,
                    connected: false,
                    base_url,
                    count: 0,
                    error: Some(format!("llama.cpp returned HTTP {code}")),
                },
            )
        }
        Err(_) => (
            Vec::new(),
            LlamaStatus {
                enabled: true,
                connected: false,
                base_url: base_url.clone(),
                count: 0,
                error: Some(format!("Cannot reach llama.cpp at {base_url}")),
            },
        ),
    }
}

async fn ensure_gemini_pdf_file(
    store: &AppStore,
    http: &reqwest::Client,
    api_key: &str,
    doc: &DocumentRecord,
) -> Result<String, String> {
    if let (Some(uri), Some(ts)) = (&doc.gemini_file_uri, doc.gemini_file_uploaded_at) {
        if !uri.is_empty() && now_ms() - ts < FORTY_SIX_HOURS_MS {
            return Ok(uri.clone());
        }
    }

    let stored = doc
        .file_path
        .as_deref()
        .ok_or_else(|| "Document PDF file path is missing.".to_string())?;
    let abs_path = store.resolve_local_file(stored)?;
    let meta = tokio::fs::metadata(&abs_path)
        .await
        .map_err(|e| format!("Cannot read PDF file: {e}"))?;
    let file_len = meta.len();

    // Step 1: Start resumable upload session
    let display_name: String = doc.title.chars().take(120).collect();
    let start_resp = http
        .post(format!("{GEMINI_BASE}/upload/v1beta/files"))
        .header("x-goog-api-key", api_key)
        .header("X-Goog-Upload-Protocol", "resumable")
        .header("X-Goog-Upload-Command", "start")
        .header("X-Goog-Upload-Header-Content-Length", file_len.to_string())
        .header("X-Goog-Upload-Header-Content-Type", "application/pdf")
        .json(&json!({ "file": { "display_name": display_name } }))
        .send()
        .await
        .map_err(|e| format!("Failed initiating Gemini PDF upload: {e}"))?;

    if !start_resp.status().is_success() {
        let status = start_resp.status();
        let body = start_resp.text().await.unwrap_or_default();
        return Err(format!("Gemini Files API init failed ({status}): {body}"));
    }

    let upload_url = start_resp
        .headers()
        .get("x-goog-upload-url")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Gemini Files API did not return upload URL.".to_string())?
        .to_string();

    // Step 2: Stream PDF directly from disk without buffering entire PDF into RAM
    let file = tokio::fs::File::open(&abs_path)
        .await
        .map_err(|e| format!("Failed opening PDF file: {e}"))?;
    let stream_body = reqwest::Body::wrap_stream(ReaderStream::new(file));

    let upload_resp = http
        .post(&upload_url)
        .header(reqwest::header::CONTENT_LENGTH, file_len)
        .header("X-Goog-Upload-Offset", "0")
        .header("X-Goog-Upload-Command", "upload, finalize")
        .body(stream_body)
        .send()
        .await
        .map_err(|e| format!("Failed streaming PDF to Gemini: {e}"))?;

    if !upload_resp.status().is_success() {
        let status = upload_resp.status();
        let body = upload_resp.text().await.unwrap_or_default();
        return Err(format!("Gemini PDF upload failed ({status}): {body}"));
    }

    let mut file_info: Value = upload_resp
        .json()
        .await
        .map_err(|e| format!("Invalid Gemini Files API response: {e}"))?;
    if let Some(inner) = file_info.get("file").cloned() {
        file_info = inner;
    }

    let file_name = file_info
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Step 3: Poll if state == PROCESSING
    let mut attempts = 0;
    while file_info.get("state").and_then(|v| v.as_str()) == Some("PROCESSING")
        && !file_name.is_empty()
        && attempts < 20
    {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if let Ok(poll_resp) = http
            .get(format!("{GEMINI_BASE}/v1beta/{file_name}"))
            .header("x-goog-api-key", api_key)
            .send()
            .await
        {
            if let Ok(polled) = poll_resp.json::<Value>().await {
                file_info = polled;
            }
        }
        attempts += 1;
    }

    if file_info.get("state").and_then(|v| v.as_str()) == Some("FAILED") {
        return Err("Gemini Files API failed to process this PDF.".to_string());
    }

    let uri = file_info
        .get("uri")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gemini Files API returned no URI.".to_string())?
        .to_string();

    store.update_document_gemini_file(&doc.id, &uri, &file_name, now_ms())?;
    Ok(uri)
}

fn parse_data_url(data_url: &str) -> Option<(String, String)> {
    let rest = data_url.strip_prefix("data:")?;
    let (meta, b64) = rest.split_once(";base64,")?;
    let mime = if meta.is_empty() { "image/png" } else { meta };
    Some((mime.to_string(), b64.to_string()))
}

fn extract_inline_html_images(html: Option<&str>, limit: usize) -> Vec<Value> {
    let Some(h) = html else {
        return Vec::new();
    };
    let mut parts = Vec::new();
    let mut search = h;
    while let Some(idx) = search.find("data:image/") {
        if parts.len() >= limit {
            break;
        }
        let after = &search[idx..];
        let end = after
            .find(['"', '\'', ')', ' ', '>'])
            .unwrap_or(after.len());
        let candidate = &after[..end];
        if candidate.len() < 4_500_000 {
            if let Some((mime, data)) = parse_data_url(candidate) {
                parts.push(json!({
                    "inline_data": {
                        "mime_type": mime,
                        "data": data
                    }
                }));
            }
        }
        search = &after[end..];
    }
    parts
}

async fn build_gemini_doc_parts(
    store: &AppStore,
    http: &reqwest::Client,
    api_key: &str,
    doc: &DocumentRecord,
) -> Result<Vec<Value>, String> {
    if doc.doc_type == "pdf" {
        let uri = ensure_gemini_pdf_file(store, http, api_key, doc).await?;
        let page_note = doc
            .page_count
            .map(|p| format!(" ({p} pages)"))
            .unwrap_or_default();
        return Ok(vec![
            json!({
                "file_data": {
                    "mime_type": "application/pdf",
                    "file_uri": uri
                }
            }),
            json!({
                "text": format!(
                    "The attached PDF above is the document titled \"{}\"{}. Use both its text and its visual elements (charts, diagrams, tables, figures, equations) when answering.",
                    doc.title, page_note
                )
            }),
        ]);
    }

    let raw = doc.content_text.as_deref().unwrap_or("");
    let max_chars = 180_000;
    let slice: String = raw.chars().take(max_chars).collect();
    let trunc = if raw.chars().count() > max_chars {
        "\n\n[Note: Document text was truncated to fit context budget.]"
    } else {
        ""
    };

    let mut header = vec![
        format!("Document Title: {}", doc.title),
        format!("Format: {}", doc.doc_type),
    ];
    if let Some(u) = &doc.source_url {
        header.push(format!("Source URL: {u}"));
    }
    if let Some(b) = &doc.byline {
        header.push(format!("Author: {b}"));
    }

    let mut parts = vec![json!({
        "text": format!(
            "{}\n\n--- DOCUMENT CONTENT ---\n{}{}\n--- END DOCUMENT CONTENT ---",
            header.join("\n"),
            slice,
            trunc
        )
    })];

    let imgs = extract_inline_html_images(doc.content_html.as_deref(), 6);
    if !imgs.is_empty() {
        parts.push(json!({
            "text": format!("The following {} image(s) appear inside the document:", imgs.len())
        }));
        parts.extend(imgs);
    }
    Ok(parts)
}

pub async fn stream_gemini_chat(
    store: &AppStore,
    http: &reqwest::Client,
    api_key: &str,
    doc: &DocumentRecord,
    model: &str,
    history: &[MessageRecord],
    prompt: &str,
    quote: Option<&str>,
    page_number: Option<i64>,
    attachments: &[MessageAttachment],
    tx: &mpsc::Sender<String>,
) -> Result<(String, i64, i64, i64), String> {
    let doc_parts = build_gemini_doc_parts(store, http, api_key, doc).await?;
    let mut contents = vec![
        json!({ "role": "user", "parts": doc_parts }),
        json!({
            "role": "model",
            "parts": [{ "text": "I have loaded this document and can read both its text and visual elements. How can I help you read or analyze it?" }]
        }),
    ];

    let start_idx = history.len().saturating_sub(16);
    for msg in &history[start_idx..] {
        if msg.role == "user" {
            let mut m_parts = Vec::new();
            if let Some(q) = &msg.quote {
                let loc = msg
                    .page_number
                    .map(|p| format!(" (p. {p})"))
                    .unwrap_or_default();
                m_parts.push(json!({ "text": format!("Highlighted passage{loc}:\n> {q}\n\n") }));
            }
            for att in &msg.attachments {
                if let Some((mime, data)) = parse_data_url(&att.data_url) {
                    m_parts.push(json!({ "inline_data": { "mime_type": mime, "data": data } }));
                }
            }
            m_parts.push(json!({ "text": msg.content }));
            contents.push(json!({ "role": "user", "parts": m_parts }));
        } else {
            contents.push(json!({
                "role": "model",
                "parts": [{ "text": msg.content }]
            }));
        }
    }

    let mut cur_parts = Vec::new();
    if let Some(q) = quote {
        let loc = page_number
            .map(|p| format!(" (from page {p})"))
            .unwrap_or_default();
        cur_parts.push(json!({ "text": format!("Selected passage{loc}:\n> {q}\n\n") }));
    }
    for att in attachments {
        if let Some((mime, data)) = parse_data_url(&att.data_url) {
            let label = att
                .page_number
                .map(|p| format!("Snipped visual region from page {p}:"))
                .unwrap_or_else(|| "Attached visual region from the document:".to_string());
            cur_parts.push(json!({ "text": label }));
            cur_parts.push(json!({ "inline_data": { "mime_type": mime, "data": data } }));
        }
    }
    cur_parts.push(json!({ "text": prompt }));
    contents.push(json!({ "role": "user", "parts": cur_parts }));

    let url = format!("{GEMINI_BASE}/v1beta/models/{model}:streamGenerateContent?alt=sse");
    let resp = http
        .post(&url)
        .header("x-goog-api-key", api_key)
        .json(&json!({
            "system_instruction": {
                "parts": [{ "text": build_system_instruction(doc) }]
            },
            "contents": contents
        }))
        .send()
        .await
        .map_err(|e| format!("Gemini request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini API error ({status}): {err_body}"));
    }

    let mut stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut prompt_tokens = 0_i64;
    let mut output_tokens = 0_i64;
    let mut cached_tokens = 0_i64;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            let Some(data_str) = line.strip_prefix("data:") else {
                continue;
            };
            let data_str = data_str.trim();
            if data_str.is_empty() || data_str == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(data_str) {
                if let Some(parts) = val
                    .pointer("/candidates/0/content/parts")
                    .and_then(|v| v.as_array())
                {
                    for p in parts {
                        if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                            if !t.is_empty() {
                                full_text.push_str(t);
                                let evt = format!(
                                    "event: delta\ndata: {}\n\n",
                                    json!({ "text": t })
                                );
                                let _ = tx.send(evt).await;
                            }
                        }
                    }
                }
                if let Some(u) = val.get("usageMetadata") {
                    prompt_tokens = u
                        .get("promptTokenCount")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(prompt_tokens);
                    output_tokens = u
                        .get("candidatesTokenCount")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(output_tokens);
                    cached_tokens = u
                        .get("cachedContentTokenCount")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(cached_tokens);
                }
            }
        }
    }

    Ok((full_text, prompt_tokens, output_tokens, cached_tokens))
}

pub async fn generate_gemini_popover(
    store: &AppStore,
    http: &reqwest::Client,
    api_key: &str,
    doc: &DocumentRecord,
    model: &str,
    quote: &str,
    task_prompt: &str,
    page_number: Option<i64>,
) -> Result<(String, i64, i64, i64), String> {
    let mut parts = if doc.doc_type == "pdf" {
        build_gemini_doc_parts(store, http, api_key, doc).await?
    } else {
        let excerpt: String = doc
            .content_text
            .as_deref()
            .unwrap_or("")
            .chars()
            .take(24_000)
            .collect();
        vec![json!({
            "text": format!("Document: \"{}\"\nContext excerpt:\n{}", doc.title, excerpt)
        })]
    };

    let loc = page_number
        .map(|p| format!(" (page {p})"))
        .unwrap_or_default();
    parts.push(json!({
        "text": format!(
            "Selected passage{loc}:\n> {quote}\n\nTask: {task_prompt} Keep it brief, crisp, and formatted in Markdown."
        )
    }));

    let url = format!("{GEMINI_BASE}/v1beta/models/{model}:generateContent");
    let resp = http
        .post(&url)
        .header("x-goog-api-key", api_key)
        .json(&json!({
            "contents": [{ "role": "user", "parts": parts }]
        }))
        .send()
        .await
        .map_err(|e| format!("Gemini popover request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini API error ({status}): {body}"));
    }

    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut out_text = String::new();
    if let Some(arr) = val
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
    {
        for p in arr {
            if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                out_text.push_str(t);
            }
        }
    }

    let u = val.get("usageMetadata");
    let pt = u
        .and_then(|x| x.get("promptTokenCount"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ot = u
        .and_then(|x| x.get("candidatesTokenCount"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ct = u
        .and_then(|x| x.get("cachedContentTokenCount"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    Ok((out_text, pt, ot, ct))
}

fn build_local_doc_context(doc: &DocumentRecord, focus_page: Option<i64>) -> String {
    let raw = doc.content_text.as_deref().unwrap_or("").trim();
    let max_chars = 36_000;

    if raw.is_empty() {
        if doc.doc_type == "pdf" {
            return format!(
                "Document Title: \"{}\" (PDF).\n[Note: Text is still being extracted or this is an image-only PDF. Use Snip Region with a local vision model for visual regions.]",
                doc.title
            );
        }
        return format!(
            "Document Title: \"{}\" ({}). No plain text available.",
            doc.title, doc.doc_type
        );
    }

    let char_count = raw.chars().count();
    let excerpt = if char_count > max_chars {
        if doc.doc_type == "pdf" {
            if let Some(fp) = focus_page.filter(|p| *p > 1) {
                let marker = format!("--- Page {fp} ---");
                if let Some(byte_idx) = raw.find(&marker) {
                    let intro: String = raw.chars().take(4000).collect();
                    let focused: String = raw[byte_idx..].chars().take(max_chars - 4500).collect();
                    format!("{intro}\n\n[...omitted earlier pages...]\n\n{focused}")
                } else {
                    let head: String = raw.chars().take(max_chars).collect();
                    format!("{head}\n\n[...truncated to fit local context window...]")
                }
            } else {
                let head: String = raw.chars().take(max_chars).collect();
                format!("{head}\n\n[...truncated to fit local context window...]")
            }
        } else {
            let head: String = raw.chars().take(max_chars).collect();
            format!("{head}\n\n[...truncated to fit local context window...]")
        }
    } else {
        raw.to_string()
    };

    format!(
        "Document Title: {}\nFormat: {}\n\n--- DOCUMENT TEXT ---\n{}\n--- END DOCUMENT TEXT ---",
        doc.title, doc.doc_type, excerpt
    )
}

fn build_openai_user_content(text: String, attachments: &[MessageAttachment]) -> Value {
    if attachments.is_empty() {
        return Value::String(text);
    }
    let mut parts = vec![json!({ "type": "text", "text": text })];
    for att in attachments {
        if !att.data_url.is_empty() {
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": att.data_url }
            }));
        }
    }
    Value::Array(parts)
}

pub async fn stream_llama_chat(
    http: &reqwest::Client,
    settings: &AppSettings,
    doc: &DocumentRecord,
    model: &str,
    history: &[MessageRecord],
    prompt: &str,
    quote: Option<&str>,
    page_number: Option<i64>,
    attachments: &[MessageAttachment],
    tx: &mpsc::Sender<String>,
) -> Result<(String, i64, i64), String> {
    let base_url = settings.llama_base_url.trim_end_matches('/');
    let raw_model = strip_llama_prefix(model);

    let mut messages = vec![
        json!({
            "role": "system",
            "content": format!("{}\nYou are running locally via llama.cpp.", build_system_instruction(doc))
        }),
        json!({
            "role": "user",
            "content": build_local_doc_context(doc, page_number)
        }),
        json!({
            "role": "assistant",
            "content": format!("I have loaded the text of \"{}\". How can I help you read or analyze it?", doc.title)
        }),
    ];

    let start_idx = history.len().saturating_sub(10);
    for msg in &history[start_idx..] {
        if msg.role == "user" {
            let prefix = msg
                .quote
                .as_ref()
                .map(|q| {
                    let loc = msg
                        .page_number
                        .map(|p| format!(" (p. {p})"))
                        .unwrap_or_default();
                    format!("Highlighted passage{loc}:\n> {q}\n\n")
                })
                .unwrap_or_default();
            messages.push(json!({
                "role": "user",
                "content": build_openai_user_content(format!("{prefix}{}", msg.content), &msg.attachments)
            }));
        } else {
            messages.push(json!({ "role": "assistant", "content": msg.content }));
        }
    }

    let cur_prefix = quote
        .map(|q| {
            let loc = page_number
                .map(|p| format!(" (from page {p})"))
                .unwrap_or_default();
            format!("Selected passage{loc}:\n> {q}\n\n")
        })
        .unwrap_or_default();
    messages.push(json!({
        "role": "user",
        "content": build_openai_user_content(format!("{cur_prefix}{prompt}"), attachments)
    }));

    let mut req = http
        .post(format!("{base_url}/v1/chat/completions"))
        .json(&json!({
            "model": raw_model,
            "messages": messages,
            "stream": true,
            "stream_options": { "include_usage": true }
        }));
    if !settings.llama_api_key.is_empty() {
        req = req.bearer_auth(&settings.llama_api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Failed connecting to llama.cpp: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "llama.cpp error ({status}): {}",
            if body.is_empty() {
                "Check that llama-server is running."
            } else {
                &body
            }
        ));
    }

    let mut stream = resp.bytes_stream();
    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut prompt_tokens = 0_i64;
    let mut output_tokens = 0_i64;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            let Some(data_str) = line.strip_prefix("data:") else {
                continue;
            };
            let data_str = data_str.trim();
            if data_str.is_empty() || data_str == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(data_str) {
                if let Some(delta) = val
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                {
                    if !delta.is_empty() {
                        full_text.push_str(delta);
                        let evt = format!(
                            "event: delta\ndata: {}\n\n",
                            json!({ "text": delta })
                        );
                        let _ = tx.send(evt).await;
                    }
                }
                if let Some(u) = val.get("usage") {
                    prompt_tokens = u
                        .get("prompt_tokens")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(prompt_tokens);
                    output_tokens = u
                        .get("completion_tokens")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(output_tokens);
                }
            }
        }
    }

    Ok((full_text, prompt_tokens, output_tokens))
}

pub async fn generate_llama_popover(
    http: &reqwest::Client,
    settings: &AppSettings,
    doc: &DocumentRecord,
    model: &str,
    quote: &str,
    task_prompt: &str,
    page_number: Option<i64>,
) -> Result<(String, i64, i64), String> {
    let base_url = settings.llama_base_url.trim_end_matches('/');
    let raw_model = strip_llama_prefix(model);

    let excerpt: String = doc
        .content_text
        .as_deref()
        .unwrap_or("")
        .chars()
        .take(12_000)
        .collect();
    let loc = page_number
        .map(|p| format!(" (page {p})"))
        .unwrap_or_default();

    let mut req = http
        .post(format!("{base_url}/v1/chat/completions"))
        .json(&json!({
            "model": raw_model,
            "stream": false,
            "messages": [
                {
                    "role": "system",
                    "content": "You are a concise reading assistant. Answer briefly, accurately, and formatted in clean Markdown."
                },
                {
                    "role": "user",
                    "content": format!(
                        "Document: \"{}\"\n{}Selected passage{}:\n> {}\n\nTask: {}",
                        doc.title,
                        if excerpt.is_empty() { String::new() } else { format!("Excerpt:\n{excerpt}\n\n") },
                        loc,
                        quote,
                        task_prompt
                    )
                }
            ]
        }));
    if !settings.llama_api_key.is_empty() {
        req = req.bearer_auth(&settings.llama_api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Failed connecting to llama.cpp: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("llama.cpp error ({status}): {body}"));
    }

    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let pt = val
        .pointer("/usage/prompt_tokens")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ot = val
        .pointer("/usage/completion_tokens")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    Ok((text, pt, ot))
}
