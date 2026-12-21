'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Sparkles } from 'lucide-react';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ANNOTATION_COLORS } from '@/components/PdfViewer';
import type { AnnotationRecord, DocumentRecord, ImmersiveSettings } from '@/types';

interface ArticleViewerProps {
  doc: DocumentRecord;
  settings: ImmersiveSettings;
  annotations: AnnotationRecord[];
  initialScrollTop?: number;
  onScrollPositionChange?: (scrollTop: number) => void;
  onFontSizeChange?: (nextSize: number) => void;
  onOpenLinkInApp?: (url: string) => void;
  onTextSelect: (selection: {
    text: string;
    pageNumber: number | null;
    rect: { x: number; y: number };
  }) => void;
  onImageAsk: (dataUrl: string, label?: string) => void;
  searchQuery?: string;
  searchCaseSensitive?: boolean;
  searchMatchIndex?: number;
  onSearchResultsChange?: (total: number) => void;
}

const FONT_CLASS_MAP = {
  serif: 'font-serif',
  sans: 'font-sans',
  mono: 'font-mono',
};

function clearInlineMarks(root: HTMLElement) {
  const marks = root.querySelectorAll('mark[data-gemini-ann]');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  });
}

function applyInlineAnnotation(root: HTMLElement, ann: AnnotationRecord) {
  const needle = ann.quote.trim();
  if (needle.length < 3) return;
  const palette = ANNOTATION_COLORS[ann.color] || ANNOTATION_COLORS.amber;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const text = node.nodeValue || '';
    const idx = text.indexOf(needle);
    if (idx === -1) continue;
    if (node.parentElement?.closest('mark[data-gemini-ann], header, button')) continue;

    try {
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + needle.length);
      const mark = document.createElement('mark');
      mark.setAttribute('data-gemini-ann', ann.id);
      if (ann.kind === 'underline') {
        mark.style.backgroundColor = 'transparent';
        mark.style.color = 'inherit';
        mark.style.textDecoration = 'underline';
        mark.style.textDecorationColor = palette.stroke;
        mark.style.textDecorationThickness = '2.5px';
        mark.style.textUnderlineOffset = '3px';
      } else {
        mark.style.backgroundColor = palette.fill;
        mark.style.color = 'inherit';
        mark.style.borderRadius = '3px';
        mark.style.padding = '0 2px';
      }
      range.surroundContents(mark);
      break;
    } catch {
      // Skip quotes spanning complex element boundaries
    }
  }
}

function clearFindMarks(root: HTMLElement) {
  const marks = root.querySelectorAll('mark[data-find-match]');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  });
}

function applyFindHighlights(
  root: HTMLElement,
  query: string,
  caseSensitive: boolean
): HTMLElement[] {
  const needle = query.trim();
  if (!needle) return [];
  const compareNeedle = caseSensitive ? needle : needle.toLowerCase();

  // Collect text nodes first so modifying DOM while iterating never skips or loops
  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    if (
      node.parentElement?.closest(
        'button, script, style, svg, math, .katex-mathml, .mermaid-svg-host, mark[data-find-match]'
      )
    ) {
      continue;
    }
    textNodes.push(node);
  }

  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const raw = textNode.nodeValue || '';
    const hay = caseSensitive ? raw : raw.toLowerCase();
    if (!hay.includes(compareNeedle)) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    let idx = hay.indexOf(compareNeedle, cursor);
    while (idx !== -1) {
      if (idx > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, idx)));
      }
      const mark = document.createElement('mark');
      mark.setAttribute('data-find-match', String(createdMarks.length));
      mark.textContent = raw.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      createdMarks.push(mark);
      cursor = idx + needle.length;
      idx = hay.indexOf(compareNeedle, cursor);
    }
    if (cursor < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }

  return createdMarks;
}

export function ArticleViewer({
  doc,
  settings,
  annotations,
  initialScrollTop,
  onScrollPositionChange,
  onFontSizeChange,
  onOpenLinkInApp,
  onTextSelect,
  onImageAsk,
  searchQuery = '',
  searchCaseSensitive = false,
  searchMatchIndex = 0,
  onSearchResultsChange,
}: ArticleViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const findMarksRef = useRef<HTMLElement[]>([]);
  const fontSizeRef = useRef(settings.fontSize);
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const [hoveredImg, setHoveredImg] = useState<{
    src: string;
    alt: string;
    top: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    fontSizeRef.current = settings.fontSize;
  }, [settings.fontSize]);

  // Smooth macOS trackpad pinch-to-zoom for articles/docs/markdown (supports BOTH WebKit GestureEvent & Wheel)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !onFontSizeChange) return;

    let accum = 0;
    let gestureBase = fontSizeRef.current;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      accum += -e.deltaY * 0.04;
      if (Math.abs(accum) >= 1) {
        const step = accum > 0 ? Math.floor(accum) : Math.ceil(accum);
        accum -= step;
        const next = Math.max(12, Math.min(32, fontSizeRef.current + step));
        if (next !== fontSizeRef.current) {
          fontSizeRef.current = next;
          onFontSizeChange(next);
        }
      }
    };

    const handleGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBase = fontSizeRef.current;
    };

    const handleGestureChange = (e: Event) => {
      e.preventDefault();
      const scale = (e as unknown as { scale?: number }).scale || 1;
      const next = Math.max(12, Math.min(32, Math.round(gestureBase * scale)));
      if (next !== fontSizeRef.current) {
        fontSizeRef.current = next;
        onFontSizeChange(next);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('gesturestart', handleGestureStart, { passive: false });
    el.addEventListener('gesturechange', handleGestureChange, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('gesturestart', handleGestureStart);
      el.removeEventListener('gesturechange', handleGestureChange);
    };
  }, [onFontSizeChange]);

  // Render saved highlights & underlines visually inside the article body
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    clearInlineMarks(body);
    const textAnns = annotations.filter(
      (a) => a.kind === 'highlight' || a.kind === 'underline'
    );
    for (const ann of textAnns) {
      applyInlineAnnotation(body, ann);
    }
    return () => {
      clearInlineMarks(body);
    };
  }, [annotations, doc.id, doc.content_html, doc.content_text]);

  // In-document Find (Cmd+F): highlight all matches across title + article body
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    clearFindMarks(root);
    findMarksRef.current = [];

    const trimmed = searchQuery.trim();
    if (!trimmed) {
      onSearchResultsChange?.(0);
      return;
    }

    const marks = applyFindHighlights(root, trimmed, searchCaseSensitive);
    findMarksRef.current = marks;
    onSearchResultsChange?.(marks.length);

    return () => {
      clearFindMarks(root);
      findMarksRef.current = [];
    };
  }, [searchQuery, searchCaseSensitive, doc.id, doc.content_html, doc.content_text, annotations, onSearchResultsChange]);

  // Highlight and scroll to the active Find match
  useEffect(() => {
    const marks = findMarksRef.current;
    if (marks.length === 0) return;
    const safeIdx = ((searchMatchIndex % marks.length) + marks.length) % marks.length;
    marks.forEach((m, i) => {
      if (i === safeIdx) {
        m.setAttribute('data-find-active', 'true');
      } else {
        m.removeAttribute('data-find-active');
      }
    });
    marks[safeIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [searchMatchIndex, searchQuery, searchCaseSensitive, doc.id, doc.content_html, doc.content_text, annotations]);

  // Manage Paragraph Focus spotlight class + j/k navigation
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;

    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>('p, li, blockquote, pre, h1, h2, h3, h4, figure')
    );

    blocks.forEach((b) => b.classList.remove('focus-block-active'));
    if (!settings.paragraphFocus || blocks.length === 0) return;

    const safeIdx = Math.max(0, Math.min(focusedIndex, blocks.length - 1));
    blocks[safeIdx]?.classList.add('focus-block-active');

    const handleClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest(
        'p, li, blockquote, pre, h1, h2, h3, h4, figure'
      ) as HTMLElement | null;
      if (target) {
        const idx = blocks.indexOf(target);
        if (idx !== -1) setFocusedIndex(idx);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = Math.min(blocks.length - 1, prev + 1);
          blocks[next]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return next;
        });
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedIndex((prev) => {
          const next = Math.max(0, prev - 1);
          blocks[next]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return next;
        });
      }
    };

    root.addEventListener('click', handleClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      root.removeEventListener('click', handleClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [settings.paragraphFocus, focusedIndex, doc.id]);

  useEffect(() => {
    setFocusedIndex(0);
    setHoveredImg(null);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = initialScrollTop || 0;
    }
  }, [doc.id, initialScrollTop]);

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement | null)?.closest('a') as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href');
    if (!rawHref) return;

    // Allow in-page #section anchor scrolling naturally
    if (rawHref.startsWith('#')) {
      const targetId = rawHref.slice(1);
      const targetEl = articleRef.current?.querySelector(`[id="${CSS.escape(targetId)}"]`);
      if (targetEl) {
        e.preventDefault();
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    // Cmd/Ctrl+Click still opens externally if explicitly desired
    if (e.metaKey || e.ctrlKey) return;

    let resolvedUrl: string | null = null;
    try {
      const parsed = new URL(rawHref, doc.source_url || undefined);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        resolvedUrl = parsed.toString();
      }
    } catch {
      resolvedUrl = null;
    }

    if (resolvedUrl && onOpenLinkInApp) {
      e.preventDefault();
      e.stopPropagation();
      onOpenLinkInApp(resolvedUrl);
    }
  };

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const text = sel.toString().trim();
    if (text.length < 2) return;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    onTextSelect({
      text,
      pageNumber: null,
      rect: { x: rect.left + rect.width / 2, y: rect.top },
    });
  };

  const handleMouseOver = (e: React.MouseEvent<HTMLDivElement>) => {
    const img = (e.target as HTMLElement)?.closest('img') as HTMLImageElement | null;
    if (!img || !articleRef.current) return;
    const containerRect = articleRef.current.getBoundingClientRect();
    const imgRect = img.getBoundingClientRect();
    if (imgRect.width < 60 || imgRect.height < 60) return;
    setHoveredImg({
      src: img.src,
      alt: img.alt || 'Embedded image',
      top: imgRect.top - containerRect.top + 10,
      left: imgRect.left - containerRect.left + 10,
    });
  };

  const handleAskAboutHoveredImage = async () => {
    if (!hoveredImg) return;
    const { src, alt } = hoveredImg;
    if (src.startsWith('data:image/')) {
      onImageAsk(src, alt);
      return;
    }
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('CORS blocked'));
        img.src = src;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        onImageAsk(canvas.toDataURL('image/png'), alt);
        return;
      }
    } catch {
      onTextSelect({
        text: `[Image: ${alt || src}]`,
        pageNumber: null,
        rect: { x: window.innerWidth / 2, y: 180 },
      });
    }
  };

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto px-6 py-10 md:px-12"
      style={{ background: 'var(--bg-surface)' }}
      onScroll={(e) => onScrollPositionChange?.(e.currentTarget.scrollTop)}
      onMouseUp={handleMouseUp}
    >
      <article
        ref={articleRef}
        onMouseOver={handleMouseOver}
        onMouseLeave={() => setHoveredImg(null)}
        className={`relative mx-auto transition-all duration-200 ${FONT_CLASS_MAP[settings.font]} ${
          settings.paragraphFocus ? 'paragraph-focus-active' : ''
        }`}
        style={{
          maxWidth: `${settings.maxWidth}ch`,
          fontSize: `${settings.fontSize}px`,
          lineHeight: settings.lineHeight,
        }}
      >
        {/* Document Header */}
        <header className="mb-8 border-b pb-6" style={{ borderColor: 'var(--border-color)' }}>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
            <span
              className="rounded-full px-2.5 py-0.5 font-medium uppercase tracking-wider text-[10px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              {doc.type}
            </span>
            {doc.site_name && <span>{doc.site_name}</span>}
            {doc.byline && <span>· {doc.byline}</span>}
            {doc.source_url && (
              <a
                href={doc.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Original <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <h1
            className="text-3xl font-bold tracking-tight leading-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            {doc.title}
          </h1>
          {settings.paragraphFocus && (
            <p className="mt-3 text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
              Paragraph Focus active — click any paragraph or use{' '}
              <kbd className="rounded border px-1 py-0.5 text-[10px]">j</kbd> /{' '}
              <kbd className="rounded border px-1 py-0.5 text-[10px]">k</kbd> to step through.
            </p>
          )}
        </header>

        {/* Hover action button for images */}
        {hoveredImg && (
          <button
            type="button"
            onClick={handleAskAboutHoveredImage}
            className="absolute z-20 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-sans font-medium text-white shadow-lg transition-transform hover:scale-105 cursor-pointer"
            style={{
              top: hoveredImg.top,
              left: hoveredImg.left,
              background: 'var(--accent)',
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Ask AI about image
          </button>
        )}

        {/* Body */}
        <div ref={bodyRef} onClick={handleBodyClick}>
          {doc.type === 'markdown' ? (
            <MarkdownContent
              content={doc.content_text || ''}
              className="!text-[length:inherit] !leading-[inherit]"
            />
          ) : (
            <div
              className="reader-prose prose max-w-none !text-[length:inherit] !leading-[inherit]"
              dangerouslySetInnerHTML={{ __html: doc.content_html || '' }}
            />
          )}
        </div>
      </article>
    </div>
  );
}
