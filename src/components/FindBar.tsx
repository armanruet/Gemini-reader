'use client';

import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';

interface FindBarProps {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  totalMatches: number;
  currentIndex: number;
  searching?: boolean;
  focusSeq: number;
  onQueryChange: (next: string) => void;
  onToggleCaseSensitive: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function FindBar({
  open,
  query,
  caseSensitive,
  totalMatches,
  currentIndex,
  searching = false,
  focusSeq,
  onQueryChange,
  onToggleCaseSensitive,
  onPrev,
  onNext,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [open, focusSeq]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const counterLabel = searching
    ? 'Searching…'
    : !hasQuery
      ? ''
      : totalMatches === 0
        ? '0 / 0'
        : `${currentIndex + 1} / ${totalMatches}`;

  return (
    <div
      className="pointer-events-auto absolute right-4 top-3 z-40 flex items-center gap-1 rounded-xl border px-2.5 py-1.5 shadow-xl backdrop-blur-md"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />

      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) {
              onPrev();
            } else {
              onNext();
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="Find in document…"
        className="w-44 sm:w-56 bg-transparent text-xs outline-none placeholder:opacity-55"
        aria-label="Find in document"
      />

      {searching && (
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
      )}

      {!searching && counterLabel && (
        <span
          className={`shrink-0 px-1.5 text-[11px] tabular-nums ${
            totalMatches === 0 ? 'text-rose-500 font-medium' : ''
          }`}
          style={totalMatches > 0 ? { color: 'var(--text-muted)' } : undefined}
        >
          {counterLabel}
        </span>
      )}

      <button
        type="button"
        onClick={onToggleCaseSensitive}
        className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold transition-colors hover:opacity-85 cursor-pointer"
        style={{
          background: caseSensitive ? 'var(--accent-soft)' : 'transparent',
          color: caseSensitive ? 'var(--accent)' : 'var(--text-muted)',
        }}
        title="Match case"
        aria-label="Match case"
      >
        Aa
      </button>

      <div className="mx-0.5 h-4 w-px" style={{ background: 'var(--border-color)' }} />

      <button
        type="button"
        onClick={onPrev}
        disabled={totalMatches === 0}
        className="rounded-md p-1 transition-opacity hover:opacity-75 disabled:opacity-30 cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
        title="Previous match (⇧↵)"
        aria-label="Previous match"
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={onNext}
        disabled={totalMatches === 0}
        className="rounded-md p-1 transition-opacity hover:opacity-75 disabled:opacity-30 cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
        title="Next match (↵)"
        aria-label="Next match"
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={onClose}
        className="rounded-md p-1 transition-opacity hover:opacity-70 cursor-pointer"
        style={{ color: 'var(--text-muted)' }}
        title="Close find (Esc)"
        aria-label="Close find"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
