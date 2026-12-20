'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  FileCode2,
  FileText,
  Globe,
  Link2,
  Loader2,
  PanelLeftClose,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DocumentSummary, DocumentType } from '@/types';

interface LibrarySidebarProps {
  documents: DocumentSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onUploadFile: (file: File) => Promise<void>;
  onImportUrl: (url: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onHide?: () => void;
  importing: boolean;
}

function TypeIcon({ type }: { type: DocumentType }) {
  switch (type) {
    case 'pdf':
      return <FileText className="h-4 w-4 text-rose-500 shrink-0" />;
    case 'docx':
      return <BookOpen className="h-4 w-4 text-blue-500 shrink-0" />;
    case 'markdown':
      return <FileCode2 className="h-4 w-4 text-emerald-500 shrink-0" />;
    case 'webpage':
      return <Globe className="h-4 w-4 text-amber-500 shrink-0" />;
  }
}

export function LibrarySidebar({
  documents,
  activeId,
  onSelect,
  onUploadFile,
  onImportUrl,
  onDelete,
  onHide,
  importing,
}: LibrarySidebarProps) {
  const [urlInput, setUrlInput] = useState('');
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const filtered = documents.filter((d) =>
    d.title.toLowerCase().includes(search.toLowerCase()) ||
    (d.site_name || '').toLowerCase().includes(search.toLowerCase())
  );

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || importing) return;
    await onImportUrl(urlInput.trim());
    setUrlInput('');
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await onUploadFile(file);
    }
  };

  return (
    <aside
      className="flex h-full flex-col"
      style={{
        background: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {/* Sidebar Header + Hide Button */}
      <div
        className="flex items-center justify-between px-3 py-2 border-b"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          Library ({documents.length})
        </span>
        {onHide && (
          <button
            type="button"
            onClick={onHide}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-secondary)', background: 'var(--bg-subtle)' }}
            title="Hide Library Sidebar (⌘\)"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
            Hide
          </button>
        )}
      </div>

      {/* Import Controls */}
      <div className="p-3 space-y-2.5 border-b" style={{ borderColor: 'var(--border-color)' }}>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={importing}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-xs font-medium transition-colors cursor-pointer"
          style={{
            background: dragging ? 'var(--accent-soft)' : 'var(--bg-surface)',
            borderColor: dragging ? 'var(--accent)' : 'var(--border-color)',
            color: 'var(--text-primary)',
          }}
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
          ) : (
            <Upload className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          )}
          {importing ? 'Importing...' : 'Open PDF, DOCX, MD, or .greader'}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.md,.markdown,.txt,.greader"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onUploadFile(file);
            e.target.value = '';
          }}
        />

        <form onSubmit={handleUrlSubmit} className="flex items-center gap-1.5">
          <div
            className="flex flex-1 items-center gap-1.5 rounded-lg border px-2.5 py-1.5"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
          >
            <Link2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
            <input
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Paste webpage or PDF URL..."
              className="w-full bg-transparent text-xs outline-none placeholder:opacity-60"
            />
          </div>
          <button
            type="submit"
            disabled={importing || !urlInput.trim()}
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
            style={{ background: 'var(--accent)' }}
          >
            Add
          </button>
        </form>
      </div>

      {/* Filter */}
      {documents.length > 0 && (
        <div className="px-3 pt-2.5">
          <div
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5"
            style={{ background: 'var(--bg-subtle)' }}
          >
            <Search className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter library..."
              className="w-full bg-transparent text-xs outline-none placeholder:opacity-60"
            />
          </div>
        </div>
      )}

      {/* Document List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {documents.length === 0
              ? 'Your library is empty. Drop a PDF, Word doc, Markdown file, or paste a webpage URL above.'
              : 'No matching documents.'}
          </div>
        ) : (
          filtered.map((doc) => {
            const active = doc.id === activeId;
            return (
              <div
                key={doc.id}
                onClick={() => onSelect(doc.id)}
                className="group flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors cursor-pointer"
                style={{
                  background: active ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                <div className="mt-0.5">
                  <TypeIcon type={doc.type} />
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className="truncate text-xs font-medium"
                    style={{ color: active ? 'var(--accent)' : 'var(--text-primary)' }}
                  >
                    {doc.title}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    <span className="uppercase">{doc.type}</span>
                    {doc.page_count ? <span>· {doc.page_count}p</span> : null}
                    {doc.site_name ? <span className="truncate">· {doc.site_name}</span> : null}
                  </div>
                </div>
                {confirmDeleteId === doc.id ? (
                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={deletingId === doc.id}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setDeletingId(doc.id);
                        try {
                          await onDelete(doc.id);
                        } finally {
                          setDeletingId(null);
                          setConfirmDeleteId(null);
                        }
                      }}
                      className="inline-flex items-center gap-0.5 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                      title="Confirm delete"
                    >
                      {deletingId === doc.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(null);
                      }}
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
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDeleteId(doc.id);
                    }}
                    className="opacity-0 group-hover:opacity-70 hover:!opacity-100 rounded p-1 transition-opacity cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                    title="Delete document"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
