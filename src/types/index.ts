export type DocumentType = 'pdf' | 'docx' | 'markdown' | 'webpage';

export interface DocumentRecord {
  id: string;
  title: string;
  type: DocumentType;
  source_url: string | null;
  file_path: string | null;
  mime_type: string;
  file_size: number;
  page_count: number | null;
  content_html: string | null;
  content_text: string | null;
  has_cached_text?: boolean;
  byline: string | null;
  site_name: string | null;
  excerpt: string | null;
  gemini_file_uri: string | null;
  gemini_file_name: string | null;
  gemini_file_uploaded_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface DocumentSummary {
  id: string;
  title: string;
  type: DocumentType;
  source_url: string | null;
  file_size: number;
  page_count: number | null;
  byline: string | null;
  site_name: string | null;
  excerpt: string | null;
  created_at: number;
  updated_at: number;
}

export interface MessageAttachment {
  type: 'image';
  mimeType: string;
  dataUrl: string;
  label?: string;
  pageNumber?: number;
}

export interface MessageRecord {
  id: string;
  document_id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string | null;
  quote: string | null;
  page_number: number | null;
  attachments: MessageAttachment[];
  prompt_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  created_at: number;
}

export type AnnotationKind = 'highlight' | 'underline' | 'rect' | 'ellipse' | 'arrow';
export type AnnotationColor = 'amber' | 'emerald' | 'sky' | 'rose';

export interface NormalizedRect {
  x: number; // 0..1 relative to page width
  y: number; // 0..1 relative to page height
  w: number; // 0..1 (may be negative for arrow direction)
  h: number; // 0..1 (may be negative for arrow direction)
}

export interface AnnotationRecord {
  id: string;
  document_id: string;
  kind: AnnotationKind;
  quote: string;
  note: string;
  color: AnnotationColor;
  page_number: number | null;
  rects: NormalizedRect[];
  created_at: number;
}

export type ModelProvider = 'gemini' | 'llama';

export interface ModelInfo {
  id: string;
  displayName: string;
  description: string;
  provider: ModelProvider;
  tier: 'flash' | 'pro' | 'local' | 'other';
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

export interface AppSettings {
  llamaEnabled: boolean;
  llamaBaseUrl: string;
  llamaApiKey: string;
  budgetLimitEur: number;
  usdToEurRate: number;
}

export interface UsageSummary {
  totalRequests: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  estimatedCostUsd: number;
  estimatedCostEur: number;
  monthRequests: number;
  monthEstimatedCostUsd: number;
  monthEstimatedCostEur: number;
  budgetLimitEur: number;
  budgetExceeded: boolean;
}

export type ReaderTheme = 'paper' | 'sepia' | 'night' | 'contrast';
export type ReaderFont = 'serif' | 'sans' | 'mono';

export interface ImmersiveSettings {
  immersiveMode: boolean;
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number; // px, 14..24
  lineHeight: number; // 1.5..2.1
  maxWidth: number; // ch, 58..86
  paragraphFocus: boolean;
}
