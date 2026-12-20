use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use scraper::{ElementRef, Html, Selector};
use url::Url;
use uuid::Uuid;
use zip::ZipArchive;

use crate::bundle::import_greader_bundle;
use crate::db::{now_ms, AppStore};
use crate::models::DocumentRecord;

pub enum FetchedWebpage {
    Pdf {
        url: String,
        bytes: Vec<u8>,
        hostname: String,
        pathname: String,
    },
    Article {
        title: String,
        source_url: String,
        content_html: String,
        content_text: String,
        byline: Option<String>,
        site_name: Option<String>,
        excerpt: String,
    },
}

fn is_private_host(host: &str) -> bool {
    let lower = host.to_lowercase();
    if lower == "localhost"
        || lower == "127.0.0.1"
        || lower == "::1"
        || lower == "[::1]"
        || lower == "0.0.0.0"
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
    {
        return true;
    }
    if lower.starts_with("10.") || lower.starts_with("192.168.") || lower.starts_with("169.254.") {
        return true;
    }
    if let Some(rest) = lower.strip_prefix("172.") {
        if let Some(first_dot) = rest.find('.') {
            if let Ok(second) = rest[..first_dot].parse::<u8>() {
                if (16..=31).contains(&second) {
                    return true;
                }
            }
        }
    }
    false
}

pub fn sanitize_article_html(raw_html: &str, base_url: Option<&Url>) -> String {
    let mut builder = ammonia::Builder::default();
    let mut schemes: HashSet<&str> = ["http", "https", "mailto", "data"].into_iter().collect();
    if let Some(u) = base_url {
        schemes.insert(u.scheme());
        builder.url_relative(ammonia::UrlRelative::RewriteWithBase(u.clone()));
    } else {
        builder.url_relative(ammonia::UrlRelative::PassThrough);
    }
    builder.url_schemes(schemes);
    builder.add_tag_attributes("img", &["loading", "alt", "title"]);
    builder.link_rel(Some("noopener noreferrer"));
    builder.clean(raw_html).to_string()
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn parse_docx_bytes(bytes: &[u8]) -> Result<(String, String), String> {
    let reader = Cursor::new(bytes);
    let mut archive =
        ZipArchive::new(reader).map_err(|e| format!("Invalid DOCX archive: {e}"))?;

    // 1. Map relationship IDs (rId -> media target)
    let mut rels_map: HashMap<String, String> = HashMap::new();
    if let Ok(mut rels_file) = archive.by_name("word/_rels/document.xml.rels") {
        let mut rels_xml = String::new();
        let _ = rels_file.read_to_string(&mut rels_xml);
        let mut xml = Reader::from_str(&rels_xml);
        xml.config_mut().trim_text(true);
        let mut buf = Vec::new();
        loop {
            match xml.read_event_into(&mut buf) {
                Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                    if e.local_name().as_ref() == b"Relationship" {
                        let mut id = None;
                        let mut target = None;
                        for attr in e.attributes().flatten() {
                            match attr.key.local_name().as_ref() {
                                b"Id" => id = String::from_utf8(attr.value.into_owned()).ok(),
                                b"Target" => {
                                    target = String::from_utf8(attr.value.into_owned()).ok()
                                }
                                _ => {}
                            }
                        }
                        if let (Some(i), Some(t)) = (id, target) {
                            rels_map.insert(i, t);
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }

    // 2. Pre-extract up to 12 embedded images (< 3MB each) as base64 data URIs
    let mut media_data_urls: HashMap<String, String> = HashMap::new();
    for (rid, target) in &rels_map {
        if media_data_urls.len() >= 12 {
            break;
        }
        let clean_target = target.trim_start_matches('/');
        let zip_path = if clean_target.starts_with("word/") {
            clean_target.to_string()
        } else {
            format!("word/{clean_target}")
        };
        let lower = zip_path.to_lowercase();
        let mime = if lower.ends_with(".png") {
            "image/png"
        } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            "image/jpeg"
        } else if lower.ends_with(".webp") {
            "image/webp"
        } else if lower.ends_with(".gif") {
            "image/gif"
        } else {
            continue;
        };

        if let Ok(mut f) = archive.by_name(&zip_path) {
            if f.size() <= 3_000_000 {
                let mut img_bytes = Vec::with_capacity(f.size() as usize);
                if f.read_to_end(&mut img_bytes).is_ok() {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&img_bytes);
                    media_data_urls.insert(rid.clone(), format!("data:{mime};base64,{b64}"));
                }
            }
        }
    }

    // 3. Parse word/document.xml into clean semantic HTML + plain text
    let mut doc_xml = String::new();
    {
        let mut doc_file = archive
            .by_name("word/document.xml")
            .map_err(|_| "DOCX is missing word/document.xml".to_string())?;
        doc_file
            .read_to_string(&mut doc_xml)
            .map_err(|e| format!("Failed reading DOCX XML: {e}"))?;
    }

    let mut xml = Reader::from_str(&doc_xml);
    let mut buf = Vec::new();
    let mut html = String::new();
    let mut plain = String::new();

    let mut in_p = false;
    let mut p_tag = "p".to_string();
    let mut p_html = String::new();
    let mut p_text = String::new();
    let mut in_bold = false;
    let mut in_italic = false;
    let mut in_t = false;

    loop {
        match xml.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                b"p" => {
                    in_p = true;
                    p_tag = "p".to_string();
                    p_html.clear();
                    p_text.clear();
                }
                b"tbl" => html.push_str("<table><tbody>"),
                b"tr" => html.push_str("<tr>"),
                b"tc" => html.push_str("<td>"),
                b"b" => in_bold = true,
                b"i" => in_italic = true,
                b"t" => in_t = true,
                b"pStyle" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"val" {
                            let val = String::from_utf8_lossy(&attr.value).to_lowercase();
                            if val.contains("heading1") || val == "title" {
                                p_tag = "h1".to_string();
                            } else if val.contains("heading2") || val == "subtitle" {
                                p_tag = "h2".to_string();
                            } else if val.contains("heading3") {
                                p_tag = "h3".to_string();
                            } else if val.contains("heading4") {
                                p_tag = "h4".to_string();
                            }
                        }
                    }
                }
                b"blip" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"embed" {
                            let rid = String::from_utf8_lossy(&attr.value).to_string();
                            if let Some(data_url) = media_data_urls.get(&rid) {
                                let img_tag = format!(r#"<img src="{data_url}" loading="lazy" />"#);
                                if in_p {
                                    p_html.push_str(&img_tag);
                                } else {
                                    html.push_str(&img_tag);
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"pStyle" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"val" {
                            let val = String::from_utf8_lossy(&attr.value).to_lowercase();
                            if val.contains("heading1") || val == "title" {
                                p_tag = "h1".to_string();
                            } else if val.contains("heading2") || val == "subtitle" {
                                p_tag = "h2".to_string();
                            } else if val.contains("heading3") {
                                p_tag = "h3".to_string();
                            } else if val.contains("heading4") {
                                p_tag = "h4".to_string();
                            }
                        }
                    }
                }
                b"b" => in_bold = true,
                b"i" => in_italic = true,
                b"br" => {
                    if in_p {
                        p_html.push_str("<br/>");
                        p_text.push('\n');
                    }
                }
                b"tab" => {
                    if in_p {
                        p_html.push(' ');
                        p_text.push('\t');
                    }
                }
                b"blip" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"embed" {
                            let rid = String::from_utf8_lossy(&attr.value).to_string();
                            if let Some(data_url) = media_data_urls.get(&rid) {
                                let img_tag = format!(r#"<img src="{data_url}" loading="lazy" />"#);
                                if in_p {
                                    p_html.push_str(&img_tag);
                                } else {
                                    html.push_str(&img_tag);
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Text(t)) => {
                if in_t {
                    if let Ok(decoded) = t.unescape() {
                        let escaped = html_escape(&decoded);
                        if in_bold && in_italic {
                            p_html.push_str(&format!("<strong><em>{escaped}</em></strong>"));
                        } else if in_bold {
                            p_html.push_str(&format!("<strong>{escaped}</strong>"));
                        } else if in_italic {
                            p_html.push_str(&format!("<em>{escaped}</em>"));
                        } else {
                            p_html.push_str(&escaped);
                        }
                        p_text.push_str(&decoded);
                    }
                }
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"t" => in_t = false,
                b"r" => {
                    in_bold = false;
                    in_italic = false;
                }
                b"p" => {
                    in_p = false;
                    if !p_html.trim().is_empty() {
                        html.push_str(&format!("<{p_tag}>{p_html}</{p_tag}>\n"));
                    }
                    if !p_text.trim().is_empty() {
                        plain.push_str(p_text.trim());
                        plain.push_str("\n\n");
                    }
                }
                b"tc" => html.push_str("</td>"),
                b"tr" => html.push_str("</tr>"),
                b"tbl" => html.push_str("</tbody></table>\n"),
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if html.trim().is_empty() {
        html = "<p>(Empty document)</p>".to_string();
    }
    let sanitized = sanitize_article_html(&html, None);
    Ok((sanitized, plain.trim().to_string()))
}

pub fn ingest_uploaded_bytes(
    store: &AppStore,
    original_name: &str,
    content_type: &str,
    bytes: &[u8],
) -> Result<DocumentRecord, String> {
    let ext = Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| format!(".{}", s.to_lowercase()))
        .unwrap_or_default();

    if ext == ".greader" {
        return import_greader_bundle(store, bytes);
    }

    let id = Uuid::new_v4().to_string();
    let stem = Path::new(original_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Document")
        .replace(['-', '_'], " ")
        .trim()
        .to_string();
    let title = if stem.is_empty() {
        "Untitled Document".to_string()
    } else {
        stem
    };
    let now = now_ms();

    if ext == ".pdf" || content_type == "application/pdf" {
        let file_path = store.save_local_file(&id, ".pdf", bytes)?;
        let doc = DocumentRecord {
            id,
            title,
            doc_type: "pdf".to_string(),
            source_url: None,
            file_path: Some(file_path),
            mime_type: "application/pdf".to_string(),
            file_size: bytes.len() as i64,
            page_count: None,
            content_html: None,
            content_text: None,
            has_cached_text: Some(false),
            byline: None,
            site_name: None,
            excerpt: Some("PDF document".to_string()),
            gemini_file_uri: None,
            gemini_file_name: None,
            gemini_file_uploaded_at: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_document(&doc)?;
        return Ok(doc);
    }

    if ext == ".docx"
        || content_type
            == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    {
        let file_path = store.save_local_file(&id, ".docx", bytes)?;
        let (clean_html, clean_text) = parse_docx_bytes(bytes)?;
        let excerpt: String = clean_text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();
        let doc = DocumentRecord {
            id,
            title,
            doc_type: "docx".to_string(),
            source_url: None,
            file_path: Some(file_path),
            mime_type:
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    .to_string(),
            file_size: bytes.len() as i64,
            page_count: None,
            content_html: Some(clean_html),
            content_text: Some(clean_text),
            has_cached_text: Some(true),
            byline: None,
            site_name: None,
            excerpt: Some(if excerpt.is_empty() {
                "Word document".to_string()
            } else {
                excerpt
            }),
            gemini_file_uri: None,
            gemini_file_name: None,
            gemini_file_uploaded_at: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_document(&doc)?;
        return Ok(doc);
    }

    if ext == ".md"
        || ext == ".markdown"
        || ext == ".txt"
        || content_type.starts_with("text/")
    {
        let save_ext = if ext == ".txt" { ".txt" } else { ".md" };
        let file_path = store.save_local_file(&id, save_ext, bytes)?;
        let text = String::from_utf8_lossy(bytes).to_string();
        let h1_title = text
            .lines()
            .find_map(|l| l.trim().strip_prefix("# ").map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty());
        let resolved_title = h1_title.unwrap_or(title);
        let excerpt: String = text
            .lines()
            .map(|l| l.trim_start_matches('#').trim())
            .collect::<Vec<_>>()
            .join(" ")
            .replace(['*', '_', '`', '>'], "")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();

        let doc = DocumentRecord {
            id,
            title: resolved_title,
            doc_type: "markdown".to_string(),
            source_url: None,
            file_path: Some(file_path),
            mime_type: if ext == ".txt" {
                "text/plain".to_string()
            } else {
                "text/markdown".to_string()
            },
            file_size: bytes.len() as i64,
            page_count: None,
            content_html: None,
            content_text: Some(text),
            has_cached_text: Some(true),
            byline: None,
            site_name: None,
            excerpt: Some(if excerpt.is_empty() {
                "Markdown document".to_string()
            } else {
                excerpt
            }),
            gemini_file_uri: None,
            gemini_file_name: None,
            gemini_file_uploaded_at: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_document(&doc)?;
        return Ok(doc);
    }

    Err(format!(
        "Unsupported file type \"{}\". Supported: PDF, DOCX, Markdown (.md), Text (.txt), and .greader.",
        if ext.is_empty() { content_type } else { &ext }
    ))
}

fn is_noise_element(el: &ElementRef<'_>) -> bool {
    let tag = el.value().name();
    if matches!(
        tag,
        "script"
            | "style"
            | "noscript"
            | "nav"
            | "footer"
            | "aside"
            | "form"
            | "iframe"
            | "svg"
            | "button"
            | "canvas"
            | "dialog"
    ) {
        return true;
    }
    let class_id = format!(
        "{} {}",
        el.value().attr("class").unwrap_or(""),
        el.value().attr("id").unwrap_or("")
    )
    .to_lowercase();
    for bad in [
        "navbar",
        "nav-bar",
        "sidebar",
        "cookie",
        "banner",
        "popup",
        "modal",
        "newsletter",
        "comment",
        "share-bar",
        "social-share",
        "related-posts",
        "advertisement",
    ] {
        if class_id.contains(bad) && !matches!(tag, "article" | "main" | "body") {
            return true;
        }
    }
    false
}

fn collect_clean_node_html(el: ElementRef<'_>, out_html: &mut String, out_text: &mut String) {
    if is_noise_element(&el) {
        return;
    }
    let tag = el.value().name();
    let keep_wrapper = matches!(
        tag,
        "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "p"
            | "ul"
            | "ol"
            | "li"
            | "blockquote"
            | "pre"
            | "code"
            | "table"
            | "thead"
            | "tbody"
            | "tr"
            | "th"
            | "td"
            | "figure"
            | "figcaption"
            | "strong"
            | "b"
            | "em"
            | "i"
            | "a"
            | "img"
            | "br"
            | "hr"
    );

    if tag == "img" {
        if let Some(src) = el.value().attr("src").or_else(|| el.value().attr("data-src")) {
            let alt = html_escape(el.value().attr("alt").unwrap_or(""));
            let src_esc = html_escape(src);
            out_html.push_str(&format!(r#"<img src="{src_esc}" alt="{alt}" loading="lazy" />"#));
        }
        return;
    }
    if tag == "br" || tag == "hr" {
        out_html.push_str(&format!("<{tag}/>"));
        out_text.push('\n');
        return;
    }

    if keep_wrapper {
        if tag == "a" {
            if let Some(href) = el.value().attr("href") {
                out_html.push_str(&format!(r#"<a href="{}">"#, html_escape(href)));
            } else {
                out_html.push_str("<a>");
            }
        } else {
            out_html.push_str(&format!("<{tag}>"));
        }
    }

    for child in el.children() {
        if let Some(t) = child.value().as_text() {
            let raw = t.text.as_ref();
            out_html.push_str(&html_escape(raw));
            out_text.push_str(raw);
        } else if let Some(child_el) = ElementRef::wrap(child) {
            collect_clean_node_html(child_el, out_html, out_text);
        }
    }

    if keep_wrapper {
        out_html.push_str(&format!("</{tag}>"));
        if matches!(
            tag,
            "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "blockquote" | "pre" | "tr"
        ) {
            out_html.push('\n');
            out_text.push_str("\n\n");
        }
    }
}

fn extract_readable_article(html_str: &str, final_url: &Url) -> FetchedWebpage {
    let doc = Html::parse_document(html_str);

    let meta_content = |sel_str: &str| -> Option<String> {
        let sel = Selector::parse(sel_str).ok()?;
        doc.select(&sel)
            .next()
            .and_then(|m| m.value().attr("content"))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };

    let title = meta_content(r#"meta[property="og:title"]"#)
        .or_else(|| {
            Selector::parse("title")
                .ok()
                .and_then(|s| doc.select(&s).next())
                .map(|t| t.text().collect::<String>().trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            Selector::parse("h1")
                .ok()
                .and_then(|s| doc.select(&s).next())
                .map(|t| t.text().collect::<String>().trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| final_url.host_str().unwrap_or("Webpage").to_string());

    let site_name = meta_content(r#"meta[property="og:site_name"]"#).or_else(|| {
        final_url
            .host_str()
            .map(|h| h.trim_start_matches("www.").to_string())
    });

    let byline = meta_content(r#"meta[name="author"]"#)
        .or_else(|| meta_content(r#"meta[property="article:author"]"#))
        .or_else(|| {
            Selector::parse(r#"[rel="author"]"#)
                .ok()
                .and_then(|s| doc.select(&s).next())
                .map(|e| e.text().collect::<String>().trim().to_string())
                .filter(|s| !s.is_empty())
        });

    let candidate_selectors = [
        "article",
        "[role=\"main\"]",
        "main",
        "#mw-content-text",
        ".post-content",
        ".article-content",
        ".entry-content",
        ".prose",
        "body",
    ];

    let mut best_el: Option<ElementRef<'_>> = None;
    let mut best_len: usize = 0;

    for sel_str in candidate_selectors {
        if let Ok(sel) = Selector::parse(sel_str) {
            for el in doc.select(&sel) {
                let text_len: usize = el.text().map(|t| t.trim().len()).sum();
                if text_len > best_len {
                    best_len = text_len;
                    best_el = Some(el);
                }
            }
            if best_len >= 450 {
                break;
            }
        }
    }

    let mut raw_article_html = String::new();
    let mut raw_article_text = String::new();
    if let Some(root_el) = best_el {
        collect_clean_node_html(root_el, &mut raw_article_html, &mut raw_article_text);
    }

    if raw_article_html.trim().is_empty() {
        raw_article_html = "<p>No readable article content found on this page.</p>".to_string();
    }

    let sanitized_html = sanitize_article_html(&raw_article_html, Some(final_url));
    let normalized_text = raw_article_text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");

    let excerpt = meta_content(r#"meta[name="description"]"#)
        .or_else(|| meta_content(r#"meta[property="og:description"]"#))
        .unwrap_or_else(|| {
            normalized_text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(180)
                .collect()
        });

    FetchedWebpage::Article {
        title,
        source_url: final_url.to_string(),
        content_html: sanitized_html,
        content_text: normalized_text,
        byline,
        site_name,
        excerpt,
    }
}

pub async fn fetch_readable_webpage(
    http: &reqwest::Client,
    raw_url: &str,
    allow_pdf_bytes: bool,
) -> Result<FetchedWebpage, String> {
    let parsed = Url::parse(raw_url.trim())
        .map_err(|_| "Please enter a valid http:// or https:// URL.".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http:// and https:// URLs are supported.".to_string());
    }
    let host = parsed.host_str().unwrap_or("");
    if is_private_host(host) {
        return Err("Private or local network URLs cannot be imported.".to_string());
    }

    let resp = http
        .get(parsed.clone())
        .timeout(Duration::from_secs(15))
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        )
        .header(
            reqwest::header::ACCEPT,
            "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8",
        )
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "Fetching that URL timed out after 15 seconds.".to_string()
            } else {
                format!("Failed to fetch URL: {e}")
            }
        })?;

    if !resp.status().is_success() {
        return Err(format!(
            "Could not load page (HTTP {}). Note: login-gated or paywalled pages cannot be fetched directly.",
            resp.status().as_u16()
        ));
    }

    let final_url = resp.url().clone();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if content_type.contains("application/pdf")
        || final_url.path().to_lowercase().ends_with(".pdf")
    {
        let hostname = final_url.host_str().unwrap_or("web").to_string();
        let pathname = final_url.path().to_string();
        let bytes = if allow_pdf_bytes {
            resp.bytes()
                .await
                .map_err(|e| format!("Failed downloading PDF: {e}"))?
                .to_vec()
        } else {
            Vec::new()
        };
        return Ok(FetchedWebpage::Pdf {
            url: final_url.to_string(),
            bytes,
            hostname,
            pathname,
        });
    }

    let html_str = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading webpage text: {e}"))?;

    Ok(extract_readable_article(&html_str, &final_url))
}

pub async fn ingest_webpage_url(
    store: &AppStore,
    http: &reqwest::Client,
    raw_url: &str,
) -> Result<DocumentRecord, String> {
    let fetched = fetch_readable_webpage(http, raw_url, true).await?;
    let id = Uuid::new_v4().to_string();
    let now = now_ms();

    match fetched {
        FetchedWebpage::Pdf {
            url,
            bytes,
            hostname,
            pathname,
        } => {
            let file_path = store.save_local_file(&id, ".pdf", &bytes)?;
            let raw_name = Path::new(&pathname)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&hostname)
                .replace(['-', '_'], " ")
                .trim()
                .to_string();
            let title = if raw_name.is_empty() {
                hostname.clone()
            } else {
                raw_name
            };
            let doc = DocumentRecord {
                id,
                title,
                doc_type: "pdf".to_string(),
                source_url: Some(url),
                file_path: Some(file_path),
                mime_type: "application/pdf".to_string(),
                file_size: bytes.len() as i64,
                page_count: None,
                content_html: None,
                content_text: None,
                has_cached_text: Some(false),
                byline: None,
                site_name: Some(hostname.clone()),
                excerpt: Some(format!("PDF imported from {hostname}")),
                gemini_file_uri: None,
                gemini_file_name: None,
                gemini_file_uploaded_at: None,
                created_at: now,
                updated_at: now,
            };
            store.insert_document(&doc)?;
            Ok(doc)
        }
        FetchedWebpage::Article {
            title,
            source_url,
            content_html,
            content_text,
            byline,
            site_name,
            excerpt,
        } => {
            let size = content_html.len() as i64;
            let doc = DocumentRecord {
                id,
                title,
                doc_type: "webpage".to_string(),
                source_url: Some(source_url),
                file_path: None,
                mime_type: "text/html".to_string(),
                file_size: size,
                page_count: None,
                content_html: Some(content_html),
                content_text: Some(content_text),
                has_cached_text: Some(true),
                byline,
                site_name,
                excerpt: Some(excerpt),
                gemini_file_uri: None,
                gemini_file_name: None,
                gemini_file_uploaded_at: None,
                created_at: now,
                updated_at: now,
            };
            store.insert_document(&doc)?;
            Ok(doc)
        }
    }
}
