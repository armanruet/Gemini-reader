'use client';

import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Cpu,
  Highlighter,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  Sparkles,
  Underline,
  Volume2,
  X,
} from 'lucide-react';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ANNOTATION_COLORS } from '@/components/PdfViewer';
import type { AnnotationColor, AnnotationKind, NormalizedRect } from '@/types';

interface SelectionPopoverProps {
  documentId: string;
  model: string;
  overrideContext?: { title: string; text: string } | null;
  activeColor: AnnotationColor;
  onSelectColor: (color: AnnotationColor) => void;
  selection: {
    text: string;
    pageNumber: number | null;
    rects?: NormalizedRect[];
    rect: { x: number; y: number };
  };
  onClose: () => void;
  onAskInChat: (quote: string, pageNumber: number | null, initialPrompt?: string) => void;
  onSpeak?: (text: string, pageNumber: number | null, label?: string) => void;
  onSaveAnnotation: (payload: {
    kind: AnnotationKind;
    color: AnnotationColor;
    quote: string;
    pageNumber: number | null;
    rects?: NormalizedRect[];
  }) => void;
  onUsageUpdate: () => void;
}

type PopoverAction = 'explain' | 'simplify' | 'define';

function formatModelLabel(modelId: string): { isLocal: boolean; label: string } {
  if (modelId.startsWith('llama::')) {
    const raw = modelId.slice(7).split('/').pop() || modelId.slice(7);
    return { isLocal: true, label: raw.replace(/\.gguf$/i, '') };
  }
  return { isLocal: false, label: modelId };
}

export function SelectionPopover({
  documentId,
  model,
  overrideContext,
  activeColor,
  onSelectColor,
  selection,
  onClose,
  onAskInChat,
  onSpeak,
  onSaveAnnotation,
  onUsageUpdate,
}: SelectionPopoverProps) {
  const [loadingAction, setLoadingAction] = useState<PopoverAction | null>(null);
  const [result, setResult] = useState<{
    action: PopoverAction;
    text: string;
    usedModel: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { isLocal, label: modelLabel } = formatModelLabel(model);

  const clampedX = Math.max(220, Math.min(window.innerWidth - 220, selection.rect.x));
  const openBelow = selection.rect.y < 260;
  const anchorY = openBelow
    ? Math.min(window.innerHeight - 80, selection.rect.y + 34)
    : Math.max(64, selection.rect.y - 12);

  const runInlineAction = async (action: PopoverAction) => {
    setLoadingAction(action);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/documents/${documentId}/popover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quote: selection.text,
          action,
          model,
          pageNumber: selection.pageNumber,
          overrideContext: overrideContext || null,
        }),
      });
      const data = (await res.json()) as { text?: string; model?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate inline explanation.');
      }
      setResult({ action, text: data.text || '', usedModel: data.model || model });
      onUsageUpdate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setLoadingAction(null);
    }
  };

  const resultModelInfo = result ? formatModelLabel(result.usedModel) : null;

  return (
    <div
      className={`fixed z-50 -translate-x-1/2 ${openBelow ? '' : '-translate-y-full'}`}
      style={{ left: clampedX, top: anchorY }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Floating Action Pill */}
      <div
        className="flex flex-wrap items-center gap-0.5 rounded-full border p-1 shadow-xl backdrop-blur-md"
        style={{
          background: 'var(--bg-elevated)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
      >
        <button
          type="button"
          onClick={() => runInlineAction('explain')}
          disabled={Boolean(loadingAction)}
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          style={{
            background: result?.action === 'explain' ? 'var(--accent-soft)' : 'transparent',
            color: result?.action === 'explain' ? 'var(--accent)' : 'inherit',
          }}
        >
          {isLocal ? <Cpu className="h-3.5 w-3.5 text-emerald-600" /> : <Sparkles className="h-3.5 w-3.5" />}
          Explain
        </button>

        <button
          type="button"
          onClick={() => runInlineAction('simplify')}
          disabled={Boolean(loadingAction)}
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          style={{
            background: result?.action === 'simplify' ? 'var(--accent-soft)' : 'transparent',
            color: result?.action === 'simplify' ? 'var(--accent)' : 'inherit',
          }}
        >
          <Lightbulb className="h-3.5 w-3.5" />
          Simplify
        </button>

        <button
          type="button"
          onClick={() => runInlineAction('define')}
          disabled={Boolean(loadingAction)}
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          style={{
            background: result?.action === 'define' ? 'var(--accent-soft)' : 'transparent',
            color: result?.action === 'define' ? 'var(--accent)' : 'inherit',
          }}
        >
          <BookOpen className="h-3.5 w-3.5" />
          Define
        </button>

        <div className="mx-1 h-4 w-px" style={{ background: 'var(--border-color)' }} />

        <button
          type="button"
          onClick={() => {
            onAskInChat(selection.text, selection.pageNumber);
            onClose();
          }}
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--accent)' }}
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          Ask
        </button>

        {onSpeak && (
          <button
            type="button"
            onClick={() => {
              onSpeak(selection.text, selection.pageNumber);
              onClose();
            }}
            className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
            title="Listen to selection (Kokoro-82M)"
            aria-label="Listen to selection"
          >
            <Volume2 className="h-3.5 w-3.5" />
          </button>
        )}

        <div className="mx-1 h-4 w-px" style={{ background: 'var(--border-color)' }} />

        {/* Highlight & Underline + Color Swatches */}
        <button
          type="button"
          onClick={() => {
            onSaveAnnotation({
              kind: 'highlight',
              color: activeColor,
              quote: selection.text,
              pageNumber: selection.pageNumber,
              rects: selection.rects,
            });
            window.getSelection()?.removeAllRanges();
            onClose();
          }}
          className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          title="Highlight text"
        >
          <Highlighter className="h-3.5 w-3.5" style={{ color: ANNOTATION_COLORS[activeColor].stroke }} />
        </button>

        <button
          type="button"
          onClick={() => {
            onSaveAnnotation({
              kind: 'underline',
              color: activeColor,
              quote: selection.text,
              pageNumber: selection.pageNumber,
              rects: selection.rects,
            });
            window.getSelection()?.removeAllRanges();
            onClose();
          }}
          className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
          title="Underline text"
        >
          <Underline className="h-3.5 w-3.5" style={{ color: ANNOTATION_COLORS[activeColor].stroke }} />
        </button>

        <div className="flex items-center gap-1 px-1">
          {(Object.keys(ANNOTATION_COLORS) as AnnotationColor[]).map((col) => (
            <button
              key={col}
              type="button"
              onClick={() => onSelectColor(col)}
              className="h-3.5 w-3.5 rounded-full transition-transform hover:scale-110 cursor-pointer"
              style={{
                backgroundColor: ANNOTATION_COLORS[col].dot,
                outline: activeColor === col ? '2px solid var(--text-primary)' : 'none',
                outlineOffset: '1px',
              }}
              title={`Color: ${ANNOTATION_COLORS[col].label}`}
            />
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-full p-1 transition-colors hover:opacity-70 cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
          aria-label="Close popover"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Inline AI Result Card */}
      {(loadingAction || result || error) && (
        <div
          className="mt-2 w-[380px] max-w-[90vw] rounded-xl border p-3.5 shadow-2xl"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--border-color)',
            color: 'var(--text-primary)',
          }}
        >
          {loadingAction && (
            <div className="flex items-center gap-2 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="truncate">
                {isLocal
                  ? `Local (${modelLabel}) is generating a concise ${loadingAction}...`
                  : `Gemini is generating a concise ${loadingAction}...`}
              </span>
            </div>
          )}

          {error && <p className="text-xs text-red-500">{error}</p>}

          {result && resultModelInfo && (
            <>
              <div className="max-h-60 overflow-y-auto pr-1 text-xs">
                <MarkdownContent content={result.text} />
              </div>
              <div
                className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <span
                  className={`inline-flex items-center gap-1 truncate text-[11px] ${
                    resultModelInfo.isLocal ? 'text-emerald-600 font-medium' : ''
                  }`}
                  style={!resultModelInfo.isLocal ? { color: 'var(--text-muted)' } : undefined}
                  title={result.usedModel}
                >
                  {resultModelInfo.isLocal ? (
                    <>
                      <Cpu className="h-3 w-3 shrink-0" />
                      Local · {resultModelInfo.label} (€0)
                    </>
                  ) : (
                    <>Gemini · {resultModelInfo.label}</>
                  )}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {onSpeak && result.text.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onSpeak(
                          result.text,
                          selection.pageNumber,
                          `${result.action.charAt(0).toUpperCase() + result.action.slice(1)} (AI)`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors hover:opacity-85 cursor-pointer"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                      title={`Listen to ${result.action}`}
                      aria-label={`Listen to ${result.action}`}
                    >
                      <Volume2 className="h-3 w-3" />
                      Listen
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onAskInChat(
                        selection.text,
                        selection.pageNumber,
                        `Let's dig deeper into this passage (${result.action}):`
                      );
                      onClose();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    Continue in Chat
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
