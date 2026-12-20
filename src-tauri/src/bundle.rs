use std::fs;
use std::io::{Read, Write};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{now_ms, AppStore};
use crate::models::{
    AnnotationRecord, DocumentRecord, MessageAttachment, MessageRecord, NormalizedRect,
};

const MAGIC: &[u8; 5] = b"GRDR1";

#[derive(Debug, Serialize, Deserialize)]
struct BundleDocMeta {
    title: String,
    #[serde(rename = "type")]
    doc_type: String,
    source_url: Option<String>,
    mime_type: String,
    file_ext: Option<String>,
    file_size: i64,
    page_count: Option<i64>,
    content_html: Option<String>,
    content_text: Option<String>,
    byline: Option<String>,
    site_name: Option<String>,
    excerpt: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct BundleAnnotation {
    #[serde(default = "default_highlight")]
    kind: String,
    #[serde(default)]
    quote: String,
    #[serde(default)]
    note: String,
    #[serde(default = "default_amber")]
    color: String,
    page_number: Option<i64>,
    #[serde(default)]
    rects: Vec<NormalizedRect>,
    #[serde(default)]
    created_at: i64,
}

fn default_highlight() -> String {
    "highlight".to_string()
}

fn default_amber() -> String {
    "amber".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
struct BundleMessage {
    role: String,
    content: String,
    model: Option<String>,
    quote: Option<String>,
    page_number: Option<i64>,
    #[serde(default)]
    attachments: Vec<MessageAttachment>,
    #[serde(default)]
    prompt_tokens: i64,
    #[serde(default)]
    output_tokens: i64,
    #[serde(default)]
    cached_tokens: i64,
    #[serde(default)]
    created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct BundleMetadataV1 {
    version: u32,
    #[serde(rename = "exportedAt")]
    exported_at: i64,
    document: BundleDocMeta,
    #[serde(default)]
    annotations: Vec<BundleAnnotation>,
    #[serde(default)]
    messages: Vec<BundleMessage>,
}

pub fn export_greader_bundle(store: &AppStore, document_id: &str) -> Result<(String, Vec<u8>), String> {
    let doc = store
        .get_document(document_id, false)?
        .ok_or_else(|| "Document not found.".to_string())?;
    let annotations = store.list_annotations(document_id)?;
    let messages = store.list_messages(document_id)?;

    let mut file_bytes: Vec<u8> = Vec::new();
    let mut file_ext: Option<String> = None;

    if let Some(rel) = doc.file_path.as_deref() {
        if let Ok(abs) = store.resolve_local_file(rel) {
            if abs.exists() {
                if let Ok(bytes) = fs::read(&abs) {
                    file_bytes = bytes;
                    file_ext = abs
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| format!(".{}", e.to_lowercase()));
                }
            }
        }
    }

    let meta = BundleMetadataV1 {
        version: 1,
        exported_at: now_ms(),
        document: BundleDocMeta {
            title: doc.title.clone(),
            doc_type: doc.doc_type.clone(),
            source_url: doc.source_url,
            mime_type: doc.mime_type,
            file_ext,
            file_size: if !file_bytes.is_empty() {
                file_bytes.len() as i64
            } else {
                doc.file_size
            },
            page_count: doc.page_count,
            content_html: doc.content_html,
            content_text: doc.content_text,
            byline: doc.byline,
            site_name: doc.site_name,
            excerpt: doc.excerpt,
        },
        annotations: annotations
            .into_iter()
            .map(|a| BundleAnnotation {
                kind: a.kind,
                quote: a.quote,
                note: a.note,
                color: a.color,
                page_number: a.page_number,
                rects: a.rects,
                created_at: a.created_at,
            })
            .collect(),
        messages: messages
            .into_iter()
            .map(|m| BundleMessage {
                role: m.role,
                content: m.content,
                model: m.model,
                quote: m.quote,
                page_number: m.page_number,
                attachments: m.attachments,
                prompt_tokens: m.prompt_tokens,
                output_tokens: m.output_tokens,
                cached_tokens: m.cached_tokens,
                created_at: m.created_at,
            })
            .collect(),
    };

    let json_bytes = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json_bytes)
        .map_err(|e| format!("Gzip failed: {e}"))?;
    let gz_meta = encoder.finish().map_err(|e| format!("Gzip finish failed: {e}"))?;

    let mut out = Vec::with_capacity(9 + gz_meta.len() + file_bytes.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(gz_meta.len() as u32).to_be_bytes());
    out.extend_from_slice(&gz_meta);
    out.extend_from_slice(&file_bytes);

    let safe_name: String = doc
        .title
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("_");
    let base = if safe_name.is_empty() {
        "document".to_string()
    } else {
        safe_name.chars().take(80).collect()
    };

    Ok((format!("{base}.greader"), out))
}

pub fn import_greader_bundle(store: &AppStore, data: &[u8]) -> Result<DocumentRecord, String> {
    if data.len() < 12 || &data[..5] != MAGIC {
        return Err("Invalid .greader file (unrecognized header).".to_string());
    }
    let meta_len = u32::from_be_bytes([data[5], data[6], data[7], data[8]]) as usize;
    if meta_len == 0 || 9 + meta_len > data.len() {
        return Err("Corrupted .greader file (invalid metadata length).".to_string());
    }

    let gz_meta = &data[9..9 + meta_len];
    let raw_file = &data[9 + meta_len..];

    let mut decoder = GzDecoder::new(gz_meta);
    let mut json_str = String::new();
    decoder
        .read_to_string(&mut json_str)
        .map_err(|_| "Unable to decompress .greader metadata.".to_string())?;

    let meta: BundleMetadataV1 = serde_json::from_str(&json_str)
        .map_err(|e| format!("Invalid .greader JSON metadata: {e}"))?;

    if meta.version != 1 {
        return Err("Unsupported .greader bundle version.".to_string());
    }

    let new_id = Uuid::new_v4().to_string();
    let now = now_ms();

    let stored_path = if !raw_file.is_empty() {
        let ext = meta.document.file_ext.as_deref().unwrap_or(
            match meta.document.doc_type.as_str() {
                "pdf" => ".pdf",
                "docx" => ".docx",
                _ => ".md",
            },
        );
        Some(store.save_local_file(&new_id, ext, raw_file)?)
    } else {
        None
    };

    let has_cached = Some(
        meta.document
            .content_text
            .as_ref()
            .map(|t| !t.is_empty())
            .unwrap_or(false),
    );

    let doc = DocumentRecord {
        id: new_id.clone(),
        title: if meta.document.title.is_empty() {
            "Restored Document".to_string()
        } else {
            meta.document.title
        },
        doc_type: meta.document.doc_type,
        source_url: meta.document.source_url,
        file_path: stored_path,
        mime_type: meta.document.mime_type,
        file_size: if !raw_file.is_empty() {
            raw_file.len() as i64
        } else {
            meta.document.file_size
        },
        page_count: meta.document.page_count,
        content_html: meta.document.content_html,
        content_text: meta.document.content_text,
        has_cached_text: has_cached,
        byline: meta.document.byline,
        site_name: meta.document.site_name,
        excerpt: meta.document.excerpt,
        gemini_file_uri: None,
        gemini_file_name: None,
        gemini_file_uploaded_at: None,
        created_at: now,
        updated_at: now,
    };

    let anns: Vec<AnnotationRecord> = meta
        .annotations
        .into_iter()
        .map(|a| AnnotationRecord {
            id: Uuid::new_v4().to_string(),
            document_id: new_id.clone(),
            kind: a.kind,
            quote: a.quote,
            note: a.note,
            color: a.color,
            page_number: a.page_number,
            rects: a.rects,
            created_at: if a.created_at > 0 { a.created_at } else { now },
        })
        .collect();

    let msgs: Vec<MessageRecord> = meta
        .messages
        .into_iter()
        .map(|m| MessageRecord {
            id: Uuid::new_v4().to_string(),
            document_id: new_id.clone(),
            role: if m.role == "assistant" {
                "assistant".to_string()
            } else {
                "user".to_string()
            },
            content: m.content,
            model: m.model,
            quote: m.quote,
            page_number: m.page_number,
            attachments: m.attachments,
            prompt_tokens: m.prompt_tokens,
            output_tokens: m.output_tokens,
            cached_tokens: m.cached_tokens,
            created_at: if m.created_at > 0 { m.created_at } else { now },
        })
        .collect();

    store.import_bundle_atomic(&doc, &anns, &msgs)?;
    // Return slim representation if PDF
    let mut returned = doc;
    if returned.doc_type == "pdf" {
        returned.content_text = None;
    }
    Ok(returned)
}
