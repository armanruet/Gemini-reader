use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentRecord {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub doc_type: String,
    pub source_url: Option<String>,
    pub file_path: Option<String>,
    pub mime_type: String,
    pub file_size: i64,
    pub page_count: Option<i64>,
    pub content_html: Option<String>,
    pub content_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_cached_text: Option<bool>,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub gemini_file_uri: Option<String>,
    pub gemini_file_name: Option<String>,
    pub gemini_file_uploaded_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentSummary {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub doc_type: String,
    pub source_url: Option<String>,
    pub file_size: i64,
    pub page_count: Option<i64>,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageAttachment {
    #[serde(rename = "type", default = "default_image_type")]
    pub att_type: String,
    #[serde(rename = "mimeType", default = "default_png_mime")]
    pub mime_type: String,
    #[serde(rename = "dataUrl")]
    pub data_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(rename = "pageNumber", skip_serializing_if = "Option::is_none")]
    pub page_number: Option<i64>,
}

fn default_image_type() -> String {
    "image".to_string()
}

fn default_png_mime() -> String {
    "image/png".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageRecord {
    pub id: String,
    pub document_id: String,
    pub role: String,
    pub content: String,
    pub model: Option<String>,
    pub quote: Option<String>,
    pub page_number: Option<i64>,
    pub attachments: Vec<MessageAttachment>,
    pub prompt_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnotationRecord {
    pub id: String,
    pub document_id: String,
    pub kind: String,
    pub quote: String,
    pub note: String,
    pub color: String,
    pub page_number: Option<i64>,
    pub rects: Vec<NormalizedRect>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    pub description: String,
    pub provider: String,
    pub tier: String,
    #[serde(rename = "inputTokenLimit", skip_serializing_if = "Option::is_none")]
    pub input_token_limit: Option<i64>,
    #[serde(rename = "outputTokenLimit", skip_serializing_if = "Option::is_none")]
    pub output_token_limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(rename = "llamaEnabled")]
    pub llama_enabled: bool,
    #[serde(rename = "llamaBaseUrl")]
    pub llama_base_url: String,
    #[serde(rename = "llamaApiKey")]
    pub llama_api_key: String,
    #[serde(rename = "budgetLimitEur")]
    pub budget_limit_eur: f64,
    #[serde(rename = "usdToEurRate")]
    pub usd_to_eur_rate: f64,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            llama_enabled: true,
            llama_base_url: "http://127.0.0.1:8080".to_string(),
            llama_api_key: String::new(),
            budget_limit_eur: 3.0,
            usd_to_eur_rate: 0.92,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AppSettingsPatch {
    #[serde(rename = "llamaEnabled")]
    pub llama_enabled: Option<bool>,
    #[serde(rename = "llamaBaseUrl")]
    pub llama_base_url: Option<String>,
    #[serde(rename = "llamaApiKey")]
    pub llama_api_key: Option<String>,
    #[serde(rename = "budgetLimitEur")]
    pub budget_limit_eur: Option<f64>,
    #[serde(rename = "usdToEurRate")]
    pub usd_to_eur_rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageSummary {
    #[serde(rename = "totalRequests")]
    pub total_requests: i64,
    #[serde(rename = "totalPromptTokens")]
    pub total_prompt_tokens: i64,
    #[serde(rename = "totalOutputTokens")]
    pub total_output_tokens: i64,
    #[serde(rename = "totalCachedTokens")]
    pub total_cached_tokens: i64,
    #[serde(rename = "estimatedCostUsd")]
    pub estimated_cost_usd: f64,
    #[serde(rename = "estimatedCostEur")]
    pub estimated_cost_eur: f64,
    #[serde(rename = "monthRequests")]
    pub month_requests: i64,
    #[serde(rename = "monthEstimatedCostUsd")]
    pub month_estimated_cost_usd: f64,
    #[serde(rename = "monthEstimatedCostEur")]
    pub month_estimated_cost_eur: f64,
    #[serde(rename = "budgetLimitEur")]
    pub budget_limit_eur: f64,
    #[serde(rename = "budgetExceeded")]
    pub budget_exceeded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlamaStatus {
    pub enabled: bool,
    pub connected: bool,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
    pub count: usize,
    pub error: Option<String>,
}
