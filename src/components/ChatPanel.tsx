'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  Cpu,
  ImagePlus,
  Loader2,
  MessageSquare,
  Pause,
  RefreshCw,
  Scissors,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ANNOTATION_COLORS } from '@/components/PdfViewer';
import type { TtsPlaybackStatus } from '@/lib/kokoroTts';
import type {
  AnnotationKind,
  AnnotationRecord,
  DocumentRecord,
  MessageAttachment,
  MessageRecord,
  ModelInfo,
} from '@/types';

const KIND_LABELS: Record<AnnotationKind, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  rect: 'Rectangle',
  ellipse: 'Circle',
  arrow: 'Arrow',
};

interface ChatPanelProps {
  doc: DocumentRecord;
  messages: MessageRecord[];
  annotations: AnnotationRecord[];
  models: ModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => Promise<void>;
  pendingQuote: { text: string; pageNumber: number | null } | null;
  onClearPendingQuote: () => void;
  pendingAttachments: MessageAttachment[];
  onAddAttachment: (att: MessageAttachment) => void;
  onRemoveAttachment: (index: number) => void;
  onClearAttachments: () => void;
  draftPrompt: string;
  onDraftPromptChange: (val: string) => void;
  onMessagesChange: React.Dispatch<React.SetStateAction<MessageRecord[]>>;
  onDeleteAnnotation: (annotationId: string) => void;
  onJumpToPage: (page: number) => void;
  onOpenLinkInApp?: (url: string) => void;
  onToggleSnipMode?: () => void;
  onUsageUpdate: () => void;
  onOpenSettings: () => void;
  apiConfigured: boolean;
  activeTtsSourceId?: string | null;
  ttsStatus?: TtsPlaybackStatus;
  onSpeakMessage?: (msgId: string, content: string) => void;
  onToggleTtsPlayPause?: () => void;
}

const STARTER_PROMPTS = [
  'Summarize the key takeaways in bullet points.',
  'Explain any charts, figures, or diagrams in this document.',
  'List the core concepts and define key terms.',
  'Create 4 comprehension questions to test my understanding.',
];

export function ChatPanel({
  doc,
  messages,
  annotations,
  models,
  selectedModel,
  onSelectModel,
  onRefreshModels,
  pendingQuote,
  onClearPendingQuote,
  pendingAttachments,
  onAddAttachment,
  onRemoveAttachment,
  onClearAttachments,
  draftPrompt,
  onDraftPromptChange,
  onMessagesChange,
  onDeleteAnnotation,
  onJumpToPage,
  onOpenLinkInApp,
  onToggleSnipMode,
  onUsageUpdate,
  onOpenSettings,
  apiConfigured,
  activeTtsSourceId,
  ttsStatus,
  onSpeakMessage,
  onToggleTtsPlayPause,
}: ChatPanelProps) {
  const [activeTab, setActiveTab] = useState<'chat' | 'notes'>('chat');
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [refreshingModels, setRefreshingModels] = useState(false);

  // Resizable composer textarea height (px)
  const [composerHeight, setComposerHeight] = useState<number>(76);
  const [resizingComposer, setResizingComposer] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isLocalSelected = selectedModel.startsWith('llama::');
  const geminiModels = models.filter((m) => m.provider === 'gemini');
  const localModels = models.filter((m) => m.provider === 'llama');

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  useEffect(() => {
    if (pendingQuote || pendingAttachments.length > 0) {
      setActiveTab('chat');
      textareaRef.current?.focus();
    }
  }, [pendingQuote, pendingAttachments.length]);

  // Drag-resize handler for composer input height
  const startComposerResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = composerHeight;
    setResizingComposer(true);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      const next = Math.max(56, Math.min(340, startHeight + delta));
      setComposerHeight(next);
    };

    const onMouseUp = () => {
      setResizingComposer(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    try {
      await onRefreshModels();
    } finally {
      setRefreshingModels(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items);
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            onAddAttachment({
              type: 'image',
              mimeType: file.type,
              dataUrl: reader.result,
              label: 'Pasted image',
            });
          }
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const handleAttachFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onAddAttachment({
          type: 'image',
          mimeType: file.type,
          dataUrl: reader.result,
          label: file.name,
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSend = async (overridePrompt?: string) => {
    if (streaming) return;
    const prompt = (overridePrompt ?? draftPrompt).trim();
    if (!prompt && pendingAttachments.length === 0) return;

    if (!isLocalSelected && !apiConfigured) {
      setError('Add your Gemini API key in Settings or select a local llama.cpp model.');
      onOpenSettings();
      return;
    }

    setError(null);
    setStreaming(true);
    setStreamingContent('');
    setStatusText(
      isLocalSelected
        ? 'Generating locally via llama.cpp...'
        : doc.type === 'pdf'
          ? 'Preparing PDF for Gemini...'
          : 'Thinking...'
    );

    const quoteToSend = pendingQuote?.text || null;
    const pageToSend = pendingQuote?.pageNumber ?? null;
    const attachmentsToSend = [...pendingAttachments];

    onDraftPromptChange('');
    onClearPendingQuote();
    onClearAttachments();

    try {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      const response = await fetch(`/api/documents/${doc.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: prompt || 'Explain this visual region from the document in detail.',
          model: selectedModel,
          quote: quoteToSend,
          pageNumber: pageToSend,
          attachments: attachmentsToSend,
        }),
      });

      if (!response.ok || !response.body) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Request failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trimEnd();
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const rawJson = line.slice(5).trim();
            if (!rawJson) continue;
            try {
              const payload = JSON.parse(rawJson) as Record<string, unknown>;
              if (currentEvent === 'status') {
                if (typeof payload.phase === 'string') setStatusText(payload.phase);
                if (payload.userMessage) {
                  const userMsg = payload.userMessage as MessageRecord;
                  onMessagesChange((prev) => [...prev, userMsg]);
                }
              } else if (currentEvent === 'delta') {
                setStatusText(null);
                if (typeof payload.text === 'string') {
                  setStreamingContent((prev) => prev + payload.text);
                }
              } else if (currentEvent === 'done') {
                const assistantMsg = payload.assistantMessage as MessageRecord;
                onMessagesChange((prev) => [...prev, assistantMsg]);
                setStreamingContent('');
                setStatusText(null);
                onUsageUpdate();
              } else if (currentEvent === 'error') {
                setError(String(payload.error || 'Model request failed.'));
                setStatusText(null);
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stream response.');
    } finally {
      setStreaming(false);
      setStatusText(null);
    }
  };

  const [confirmClear, setConfirmClear] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside, true);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside, true);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [modelMenuOpen]);

  const activeModelObj = models.find((m) => m.id === selectedModel);
  const activeModelLabel =
    activeModelObj?.displayName ||
    (selectedModel.startsWith('llama::') ? selectedModel.slice(7) : selectedModel);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const handleClearChat = async () => {
    try {
      const res = await fetch(`/api/documents/${doc.id}/messages`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to clear conversation.');
      onMessagesChange([]);
      setConfirmClear(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear conversation.');
    }
  };

  return (
    <aside
      className="flex h-full flex-col"
      style={{
        background: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Top Header: Tabs + Model Selector */}
      <div
        className="flex items-center justify-between gap-1.5 border-b px-2.5 py-2"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div
          className="flex items-center rounded-lg p-0.5 text-xs font-medium shrink-0"
          style={{ background: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className="flex items-center gap-1 rounded-md px-2 py-1 transition-colors cursor-pointer"
            style={{
              background: activeTab === 'chat' ? 'var(--bg-elevated)' : 'transparent',
              color: activeTab === 'chat' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Chat
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('notes')}
            className="flex items-center gap-1 rounded-md px-2 py-1 transition-colors cursor-pointer"
            style={{
              background: activeTab === 'notes' ? 'var(--bg-elevated)' : 'transparent',
              color: activeTab === 'notes' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <Bookmark className="h-3.5 w-3.5" />
            Notes
            {annotations.length > 0 && (
              <span
                className="rounded-full px-1 text-[10px]"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {annotations.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-1 items-center justify-end gap-1 min-w-0">
          {/* Custom Downward Model Picker (truncates cleanly when chat pane is narrow so Refresh never overflows) */}
          <div ref={modelMenuRef} className="relative flex-1 min-w-0 max-w-[180px]">
            <button
              type="button"
              onClick={() => setModelMenuOpen((v) => !v)}
              className="flex w-full min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1 text-xs font-medium outline-none transition-colors hover:opacity-85 cursor-pointer"
              style={{
                background: 'var(--bg-surface)',
                borderColor: modelMenuOpen ? 'var(--accent)' : 'var(--border-color)',
                color: 'var(--text-primary)',
              }}
              title={`Active model: ${activeModelLabel}`}
            >
              <span className="flex min-w-0 items-center gap-1">
                {isLocalSelected ? (
                  <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                )}
                <span className="truncate">{activeModelLabel}</span>
              </span>
              <ChevronDown
                className={`h-3 w-3 shrink-0 transition-transform ${modelMenuOpen ? 'rotate-180' : ''}`}
                style={{ color: 'var(--text-muted)' }}
              />
            </button>

            {modelMenuOpen && (
              <div
                className="absolute right-0 top-full z-50 mt-1.5 w-72 max-h-80 overflow-y-auto rounded-xl border p-1.5 shadow-2xl"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
              >
                {models.length === 0 ? (
                  <div className="px-2.5 py-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {activeModelLabel}
                  </div>
                ) : (
                  <>
                    {geminiModels.length > 0 && (
                      <div className="mb-1">
                        <div
                          className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Google Gemini (API)
                        </div>
                        {geminiModels.map((m) => {
                          const active = m.id === selectedModel;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                onSelectModel(m.id);
                                setModelMenuOpen(false);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:opacity-90 cursor-pointer"
                              style={{
                                background: active ? 'var(--accent-soft)' : 'transparent',
                                color: active ? 'var(--accent)' : 'var(--text-primary)',
                              }}
                            >
                              <span className="truncate font-medium">{m.displayName}</span>
                              {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {localModels.length > 0 && (
                      <div>
                        <div
                          className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Local (llama.cpp · €0)
                        </div>
                        {localModels.map((m) => {
                          const active = m.id === selectedModel;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                onSelectModel(m.id);
                                setModelMenuOpen(false);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:opacity-90 cursor-pointer"
                              style={{
                                background: active ? 'var(--accent-soft)' : 'transparent',
                                color: active ? 'var(--accent)' : 'var(--text-primary)',
                              }}
                            >
                              <span className="truncate font-medium">{m.displayName}</span>
                              {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleRefreshModels}
            className="rounded-md p-1.5 transition-opacity hover:opacity-70 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="Refresh Gemini & local llama.cpp models"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingModels ? 'animate-spin' : ''}`} />
          </button>

          {activeTab === 'chat' && messages.length > 0 && (
            confirmClear ? (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleClearChat}
                  className="rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                  title="Confirm clear conversation"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-md p-0.5 hover:opacity-70 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title="Cancel"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="rounded-md p-1.5 transition-opacity hover:opacity-70 cursor-pointer shrink-0"
                style={{ color: 'var(--text-muted)' }}
                title="Clear conversation"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )
          )}
        </div>
      </div>

      {/* Subtle local model info strip */}
      {activeTab === 'chat' && isLocalSelected && (
        <div
          className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
            color: 'var(--text-secondary)',
          }}
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600">
            <Cpu className="h-3.5 w-3.5" />
            Local llama.cpp · €0.00 API cost
          </span>
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Uses extracted text + snipped images
          </span>
        </div>
      )}

      {/* Main Body */}
      {activeTab === 'chat' ? (
        <>
          <div className="flex-1 overflow-y-auto px-3.5 py-4 space-y-4">
            {messages.length === 0 && !streaming && (
              <div className="space-y-4 pt-4">
                <div className="text-center space-y-1.5 px-2">
                  <div
                    className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    {isLocalSelected ? <Cpu className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
                  </div>
                  <h3 className="text-sm font-semibold">Chat with this {doc.type.toUpperCase()}</h3>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {isLocalSelected
                      ? 'Running locally via llama.cpp. Extracted text is sent automatically; use Snip Region with vision models (e.g., Qwen-VL, Gemma 3) for charts.'
                      : 'Gemini reads both text and visual elements (charts, diagrams, tables, and equations). Use Snip Region to ask about any specific figure.'}
                  </p>
                </div>

                <div className="grid gap-2">
                  {STARTER_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => handleSend(q)}
                      className="rounded-xl border px-3 py-2 text-left text-xs transition-colors hover:opacity-85 cursor-pointer"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => {
              const isThisSpeaking =
                msg.role === 'assistant' &&
                Boolean(activeTtsSourceId && activeTtsSourceId === `msg:${msg.id}`) &&
                ttsStatus !== 'idle';
              const isThisPlaying = isThisSpeaking && ttsStatus === 'playing';
              const isThisLoading = isThisSpeaking && ttsStatus === 'synthesizing';
              const isThisPaused = isThisSpeaking && ttsStatus === 'paused';
              const modelShort = msg.model
                ? msg.model.startsWith('llama::')
                  ? `${msg.model.slice(7).split('/').pop()?.replace(/\.gguf$/i, '') || msg.model.slice(7)} (Local)`
                  : msg.model
                : null;

              return (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm ${
                    msg.role === 'user' ? 'rounded-br-sm' : 'rounded-bl-sm border'
                  }`}
                  style={
                    msg.role === 'user'
                      ? { background: 'var(--accent)', color: '#ffffff' }
                      : {
                          background: 'var(--bg-surface)',
                          borderColor: isThisSpeaking ? 'var(--accent)' : 'var(--border-color)',
                          color: 'var(--text-primary)',
                        }
                  }
                >
                  {msg.role === 'assistant' && msg.content.trim().length > 0 && (
                    <div
                      className="mb-2 flex items-center justify-between gap-2 border-b pb-1.5"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      <span
                        className="truncate text-[10px] font-medium"
                        style={{ color: 'var(--text-muted)' }}
                        title={modelShort || 'Assistant'}
                      >
                        {modelShort || 'Assistant'}
                        {msg.prompt_tokens + msg.output_tokens > 0
                          ? ` · ${(msg.prompt_tokens + msg.output_tokens).toLocaleString()} tok`
                          : ''}
                      </span>

                      {onSpeakMessage && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isThisPlaying || isThisPaused) {
                              onToggleTtsPlayPause?.();
                            } else {
                              onSpeakMessage(msg.id, msg.content);
                            }
                          }}
                          disabled={isThisLoading}
                          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors hover:opacity-85 disabled:opacity-60 cursor-pointer"
                          style={{
                            background: isThisSpeaking ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                            color: isThisSpeaking ? 'var(--accent)' : 'var(--text-secondary)',
                          }}
                          title={
                            isThisPlaying
                              ? 'Pause reading response'
                              : isThisPaused
                                ? 'Resume reading response'
                                : 'Listen to this response'
                          }
                          aria-label={isThisPlaying ? 'Pause reading response' : 'Listen to response'}
                        >
                          {isThisLoading ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : isThisPlaying ? (
                            <Pause className="h-3 w-3" />
                          ) : (
                            <Volume2 className="h-3 w-3" />
                          )}
                          <span>
                            {isThisLoading
                              ? 'Loading'
                              : isThisPlaying
                                ? 'Pause'
                                : isThisPaused
                                  ? 'Resume'
                                  : 'Listen'}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {msg.quote && (
                    <div
                      className="mb-2 rounded-lg border-l-2 px-2.5 py-1.5 text-xs italic opacity-90"
                      style={{
                        background: 'rgba(0,0,0,0.16)',
                        borderColor: 'rgba(255,255,255,0.6)',
                      }}
                    >
                      {msg.page_number && (
                        <span className="not-italic font-semibold mr-1">[p. {msg.page_number}]</span>
                      )}
                      “{msg.quote.length > 220 ? `${msg.quote.slice(0, 220)}…` : msg.quote}”
                    </div>
                  )}

                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-2">
                      {msg.attachments.map((att, idx) => (
                        <div key={idx} className="overflow-hidden rounded-lg border border-white/25 bg-black/15">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={att.dataUrl}
                            alt={att.label || 'Snipped visual'}
                            className="max-h-36 max-w-[220px] object-contain"
                          />
                          {att.pageNumber && (
                            <div className="px-2 py-0.5 text-[10px] text-white/90">
                              Snipped from p. {att.pageNumber}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {msg.role === 'assistant' ? (
                    <MarkdownContent
                      content={msg.content}
                      onJumpToPage={doc.type === 'pdf' ? onJumpToPage : undefined}
                      onOpenLink={onOpenLinkInApp}
                    />
                  ) : (
                    <p className="whitespace-pre-wrap leading-relaxed text-[13px]">{msg.content}</p>
                  )}
                </div>
              </div>
              );
            })}

            {/* Streaming Assistant Bubble */}
            {streaming && (
              <div className="flex flex-col items-start">
                <div
                  className="max-w-[92%] rounded-2xl rounded-bl-sm border px-3.5 py-2.5 text-sm"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {statusText && !streamingContent ? (
                    <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
                      {statusText}
                    </div>
                  ) : (
                    <MarkdownContent
                      content={streamingContent}
                      onJumpToPage={doc.type === 'pdf' ? onJumpToPage : undefined}
                      onOpenLink={onOpenLinkInApp}
                    />
                  )}
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
                {error}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Horizontal Drag Handle to resize composer height */}
          <div
            onMouseDown={startComposerResize}
            className="group relative flex h-2.5 cursor-row-resize items-center justify-center border-t transition-colors"
            style={{
              borderColor: resizingComposer ? 'var(--accent)' : 'var(--border-color)',
              background: resizingComposer ? 'var(--accent-soft)' : 'var(--bg-elevated)',
            }}
            title="Drag up or down to resize chat input"
          >
            <div
              className="h-1 w-10 rounded-full opacity-35 transition-opacity group-hover:opacity-80"
              style={{ background: 'var(--text-muted)' }}
            />
          </div>

          {/* Composer */}
          <div
            className="px-3 pb-3 pt-1.5 space-y-2"
            style={{ background: 'var(--bg-elevated)' }}
          >
            {/* Pending Quote Chip */}
            {pendingQuote && (
              <div
                className="flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="min-w-0">
                  <div className="font-medium text-[11px]" style={{ color: 'var(--accent)' }}>
                    Selected passage{pendingQuote.pageNumber ? ` (p. ${pendingQuote.pageNumber})` : ''}
                  </div>
                  <p className="truncate text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    “{pendingQuote.text}”
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClearPendingQuote}
                  className="shrink-0 p-0.5 hover:opacity-70 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Pending Snipped / Attached Images */}
            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingAttachments.map((att, idx) => (
                  <div
                    key={idx}
                    className="relative overflow-hidden rounded-lg border"
                    style={{ borderColor: 'var(--border-color)' }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={att.dataUrl}
                      alt={att.label || 'Attachment'}
                      className="h-16 w-24 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(idx)}
                      className="absolute right-1 top-1 rounded-full bg-black/70 p-0.5 text-white hover:bg-black cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                    {att.pageNumber && (
                      <div className="absolute bottom-0 inset-x-0 bg-black/65 px-1.5 py-0.5 text-[9px] text-white">
                        p. {att.pageNumber}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div
              className="flex flex-col rounded-xl border p-2 focus-within:ring-1"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-color)',
              }}
            >
              <textarea
                ref={textareaRef}
                value={draftPrompt}
                onChange={(e) => onDraftPromptChange(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                style={{ height: `${composerHeight}px`, color: 'var(--text-primary)' }}
                placeholder={
                  isLocalSelected
                    ? 'Ask your local llama.cpp model (or attach a snipped image)...'
                    : 'Ask Gemini about text, charts, or paste an image...'
                }
                className="w-full resize-none bg-transparent text-xs leading-relaxed outline-none placeholder:opacity-60"
              />

              <div className="mt-1.5 flex items-center justify-between">
                <div className="flex items-center gap-1">
                  {doc.type === 'pdf' && onToggleSnipMode && (
                    <button
                      type="button"
                      onClick={onToggleSnipMode}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors hover:opacity-80 cursor-pointer"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                      title="Snip a chart or figure from the PDF (S)"
                    >
                      <Scissors className="h-3 w-3" />
                      Snip
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors hover:opacity-80 cursor-pointer"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                    title="Attach an image"
                  >
                    <ImagePlus className="h-3 w-3" />
                    Image
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleAttachFile}
                  />
                </div>

                <button
                  type="button"
                  disabled={streaming || (!draftPrompt.trim() && pendingAttachments.length === 0)}
                  onClick={() => handleSend()}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition-opacity disabled:opacity-40 cursor-pointer"
                  style={{ background: 'var(--accent)' }}
                >
                  {streaming ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Send
                </button>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Notes / Highlights Tab */
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          {annotations.length === 0 ? (
            <div className="py-10 text-center text-xs space-y-1.5" style={{ color: 'var(--text-muted)' }}>
              <Bookmark className="mx-auto h-6 w-6 opacity-50" />
              <p>No highlights saved yet.</p>
              <p>Select any text in the reader and click the bookmark icon to save a highlight.</p>
            </div>
          ) : (
            annotations.map((ann) => {
              const palette = ANNOTATION_COLORS[ann.color] || ANNOTATION_COLORS.amber;
              return (
                <div
                  key={ann.id}
                  className="rounded-xl border p-3 space-y-2 text-xs"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: palette.dot }}
                      />
                      <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {KIND_LABELS[ann.kind] || 'Highlight'}
                      </span>
                      {ann.page_number && (
                        <button
                          type="button"
                          onClick={() => onJumpToPage(ann.page_number!)}
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          p. {ann.page_number}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteAnnotation(ann.id)}
                      className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                      title="Remove annotation"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  <blockquote
                    className="border-l-2 pl-2.5 italic leading-relaxed"
                    style={{ borderColor: palette.stroke, color: 'var(--text-primary)' }}
                  >
                    {ann.kind === 'highlight' || ann.kind === 'underline'
                      ? `“${ann.quote}”`
                      : ann.quote}
                  </blockquote>
                  {ann.note && <p style={{ color: 'var(--text-secondary)' }}>{ann.note}</p>}
                </div>
              );
            })
          )}
        </div>
      )}
    </aside>
  );
}
