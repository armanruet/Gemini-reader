'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Circle,
  Highlighter,
  Loader2,
  Scissors,
  Square,
  Trash2,
  Underline,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  AnnotationColor,
  AnnotationKind,
  AnnotationRecord,
  NormalizedRect,
} from '@/types';

export type PdfTool =
  | 'select'
  | 'highlight'
  | 'underline'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'snip';

export const ANNOTATION_COLORS: Record<
  AnnotationColor,
  { fill: string; stroke: string; dot: string; label: string }
> = {
  amber: {
    fill: 'rgba(250, 204, 21, 0.36)',
    stroke: '#d97706',
    dot: '#f59e0b',
    label: 'Yellow',
  },
  emerald: {
    fill: 'rgba(52, 211, 153, 0.34)',
    stroke: '#059669',
    dot: '#10b981',
    label: 'Green',
  },
  sky: {
    fill: 'rgba(56, 189, 248, 0.34)',
    stroke: '#0284c7',
    dot: '#0ea5e9',
    label: 'Blue',
  },
  rose: {
    fill: 'rgba(251, 113, 133, 0.34)',
    stroke: '#e11d48',
    dot: '#f43f5e',
    label: 'Pink',
  },
};

interface PdfViewerProps {
  documentId: string;
  hasCachedText?: boolean;
  needsLocalTextExtraction?: boolean;
  zoom: number;
  onZoomChange: (nextZoom: number) => void;
  activeTool: PdfTool;
  activeColor: AnnotationColor;
  annotations: AnnotationRecord[];
  targetPage: { page: number; seq: number } | null;
  onPageCount?: (count: number) => void;
  onCurrentPageChange?: (page: number) => void;
  extractPageTextRef?: React.MutableRefObject<((pageNumber: number) => Promise<string>) | null>;
  onSnipCapture: (dataUrl: string, pageNumber: number) => void;
  onCreateAnnotation: (payload: {
    kind: AnnotationKind;
    color: AnnotationColor;
    quote: string;
    pageNumber: number;
    rects: NormalizedRect[];
  }) => void;
  onDeleteAnnotation: (id: string) => void;
  onTextSelect: (selection: {
    text: string;
    pageNumber: number;
    rects: NormalizedRect[];
    rect: { x: number; y: number };
  }) => void;
  searchQuery?: string;
  searchCaseSensitive?: boolean;
  searchMatchIndex?: number;
  onSearchResultsChange?: (total: number, searching: boolean) => void;
}

interface DragBox {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

interface PdfPageCardProps {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  isVisible: boolean;
  defaultAspectRatio: number;
  zoom: number;
  activeTool: PdfTool;
  activeColor: AnnotationColor;
  pageAnnotations: AnnotationRecord[];
  isHighlighted: boolean;
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onSnipCapture: (dataUrl: string, pageNumber: number) => void;
  onCreateAnnotation: (payload: {
    kind: AnnotationKind;
    color: AnnotationColor;
    quote: string;
    pageNumber: number;
    rects: NormalizedRect[];
  }) => void;
  onDeleteAnnotation: (id: string) => void;
  onTextSelect: (selection: {
    text: string;
    pageNumber: number;
    rects: NormalizedRect[];
    rect: { x: number; y: number };
  }) => void;
  registerElement: (pageNumber: number, el: HTMLDivElement | null) => void;
  searchQuery?: string;
  searchCaseSensitive?: boolean;
  activeMatchIndexInPage?: number | null;
}

function getNormalizedSelectionRects(
  range: Range,
  pageEl: HTMLElement
): NormalizedRect[] {
  const pageBounds = pageEl.getBoundingClientRect();
  if (pageBounds.width <= 0 || pageBounds.height <= 0) return [];

  const rawRects = Array.from(range.getClientRects()).filter(
    (r) => r.width >= 2 && r.height >= 4
  );
  const normalized: NormalizedRect[] = [];

  for (const r of rawRects) {
    const x = Math.max(0, Math.min(1, (r.left - pageBounds.left) / pageBounds.width));
    const y = Math.max(0, Math.min(1, (r.top - pageBounds.top) / pageBounds.height));
    const w = Math.max(0, Math.min(1 - x, r.width / pageBounds.width));
    const h = Math.max(0, Math.min(1 - y, r.height / pageBounds.height));
    if (w < 0.002 || h < 0.002) continue;

    const prev = normalized[normalized.length - 1];
    if (
      prev &&
      Math.abs(prev.y - y) < 0.008 &&
      Math.abs(prev.h - h) < 0.01 &&
      x <= prev.x + prev.w + 0.01
    ) {
      const right = Math.max(prev.x + prev.w, x + w);
      prev.x = Math.min(prev.x, x);
      prev.w = right - prev.x;
    } else {
      normalized.push({ x, y, w, h });
    }
  }
  return normalized;
}

function PdfPageCard({
  pdf,
  pageNumber,
  isVisible,
  defaultAspectRatio,
  zoom,
  activeTool,
  activeColor,
  pageAnnotations,
  isHighlighted,
  selectedAnnotationId,
  onSelectAnnotation,
  onSnipCapture,
  onCreateAnnotation,
  onDeleteAnnotation,
  onTextSelect,
  registerElement,
  searchQuery = '',
  searchCaseSensitive = false,
  activeMatchIndexInPage = null,
}: PdfPageCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [textLayerSeq, setTextLayerSeq] = useState(0);

  // Base dimensions before page is visited, refined once rendered
  const [basePageSize, setBasePageSize] = useState<{ w: number; h: number }>({
    w: 612 * 1.35,
    h: 612 * 1.35 * defaultAspectRatio,
  });
  const dimensions = useMemo(
    () => ({
      width: Math.floor(basePageSize.w * zoom),
      height: Math.floor(basePageSize.h * zoom),
    }),
    [basePageSize.w, basePageSize.h, zoom]
  );

  const [dragBox, setDragBox] = useState<DragBox | null>(null);

  const isOverlayTool =
    activeTool === 'snip' ||
    activeTool === 'rect' ||
    activeTool === 'ellipse' ||
    activeTool === 'arrow';

  useEffect(() => {
    const el = containerRef.current;
    registerElement(pageNumber, el);
    return () => registerElement(pageNumber, null);
  }, [pageNumber, registerElement]);

  useEffect(() => {
    if (!isVisible) return;

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let textLayerInstance: { cancel: () => void } | null = null;
    let renderedPage: { cleanup?: (resetStats?: boolean) => boolean } | null = null;

    async function renderPage() {
      try {
        const pdfjs = await import('pdfjs-dist');
        const page = await pdf.getPage(pageNumber);
        renderedPage = page;
        if (cancelled) {
          page.cleanup();
          return;
        }

        const unscaledViewport = page.getViewport({ scale: 1.35 });
        setBasePageSize((prev) =>
          Math.abs(prev.w - unscaledViewport.width) > 0.5 ||
          Math.abs(prev.h - unscaledViewport.height) > 0.5
            ? { w: unscaledViewport.width, h: unscaledViewport.height }
            : prev
        );

        const viewport = page.getViewport({ scale: 1.35 * zoom });
        const displayWidth = Math.floor(viewport.width);
        const displayHeight = Math.floor(viewport.height);

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        // Balanced Retina DPI (1.75x on Mac Retina, max edge 2048px) — crisp text, lower peak GPU/WebKit RAM
        const desiredScale = Math.min(Math.max(window.devicePixelRatio || 1, 1.65), 1.75);
        const maxEdge = Math.max(viewport.width, viewport.height);
        const outputScale = Math.min(desiredScale, 2048 / Math.max(1, maxEdge));

        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${displayWidth}px`;
        canvas.style.height = `${displayHeight}px`;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const transform =
          outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;

        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          transform,
          background: 'rgb(255, 255, 255)',
        });
        await renderTask.promise;
        if (cancelled) return;

        const textDiv = textLayerRef.current;
        if (textDiv) {
          textDiv.innerHTML = '';
          textDiv.style.setProperty('--scale-factor', String(viewport.scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const tl = new pdfjs.TextLayer({
            textContentSource: textContent,
            container: textDiv,
            viewport,
          });
          textLayerInstance = tl;
          await tl.render();
          if (!cancelled) {
            setTextLayerSeq((s) => s + 1);
          }
        }
        // Release PDF.js intermediate operator/font caches right after canvas+text render completes
        page.cleanup();
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name !== 'RenderingCancelledException') {
          console.error(`Error rendering page ${pageNumber}:`, err);
        }
      }
    }

    const canvasSnapshot = canvasRef.current;
    renderPage();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
        textLayerInstance?.cancel();
        if (canvasSnapshot) {
          canvasSnapshot.width = 0;
          canvasSnapshot.height = 0;
        }
        renderedPage?.cleanup?.();
      } catch {
        // ignore cancel errors
      }
    };
  }, [pdf, pageNumber, zoom, isVisible]);

  // Highlight in-document Find (Cmd+F) matches inside this page's PDF.js textLayer
  useEffect(() => {
    const textDiv = textLayerRef.current;
    if (!textDiv || !isVisible) return;

    const existing = textDiv.querySelectorAll('mark[data-find-match]');
    existing.forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    });

    const needle = searchQuery.trim();
    if (!needle) return;
    const compareNeedle = searchCaseSensitive ? needle : needle.toLowerCase();

    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(textDiv, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      if (node.nodeValue) textNodes.push(node);
    }

    const marks: HTMLElement[] = [];
    for (const tn of textNodes) {
      const raw = tn.nodeValue || '';
      const hay = searchCaseSensitive ? raw : raw.toLowerCase();
      if (!hay.includes(compareNeedle)) continue;

      const frag = document.createDocumentFragment();
      let cursor = 0;
      let idx = hay.indexOf(compareNeedle, cursor);
      while (idx !== -1) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(raw.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.setAttribute('data-find-match', String(marks.length));
        mark.textContent = raw.slice(idx, idx + needle.length);
        frag.appendChild(mark);
        marks.push(mark);
        cursor = idx + needle.length;
        idx = hay.indexOf(compareNeedle, cursor);
      }
      if (cursor < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(cursor)));
      }
      tn.parentNode?.replaceChild(frag, tn);
    }

    if (activeMatchIndexInPage !== null && marks.length > 0) {
      const clampedIdx = Math.max(0, Math.min(marks.length - 1, activeMatchIndexInPage));
      const activeMark = marks[clampedIdx];
      activeMark.setAttribute('data-find-active', 'true');
      activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [searchQuery, searchCaseSensitive, activeMatchIndexInPage, textLayerSeq, isVisible]);

  const handleMouseUpText = () => {
    if (!isVisible || isOverlayTool) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const text = sel.toString().trim();
    if (text.length < 2) return;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const pageEl = containerRef.current;
    const rects = pageEl ? getNormalizedSelectionRects(range, pageEl) : [];

    if (activeTool === 'highlight' || activeTool === 'underline') {
      onCreateAnnotation({
        kind: activeTool,
        color: activeColor,
        quote: text,
        pageNumber,
        rects,
      });
      sel.removeAllRanges();
      return;
    }

    onTextSelect({
      text,
      pageNumber,
      rects,
      rect: { x: rect.left + rect.width / 2, y: rect.top },
    });
  };

  const handleOverlayMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isOverlayTool) return;
    e.preventDefault();
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - bounds.left;
    const y = e.clientY - bounds.top;
    setDragBox({ startX: x, startY: y, currentX: x, currentY: y });
  };

  const handleOverlayMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isOverlayTool || !dragBox) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left));
    const y = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top));
    setDragBox((prev) => (prev ? { ...prev, currentX: x, currentY: y } : null));
  };

  const handleOverlayMouseUp = () => {
    if (!isOverlayTool || !dragBox) return;
    const left = Math.min(dragBox.startX, dragBox.currentX);
    const top = Math.min(dragBox.startY, dragBox.currentY);
    const width = Math.abs(dragBox.currentX - dragBox.startX);
    const height = Math.abs(dragBox.currentY - dragBox.startY);
    const boxSnapshot = { ...dragBox };
    setDragBox(null);

    if (activeTool === 'snip') {
      if (width < 16 || height < 16) return;
      const sourceCanvas = canvasRef.current;
      if (!sourceCanvas) return;

      const scaleX = sourceCanvas.width / dimensions.width;
      const scaleY = sourceCanvas.height / dimensions.height;

      const rawW = Math.max(1, Math.round(width * scaleX));
      const rawH = Math.max(1, Math.round(height * scaleY));
      const downscale = Math.min(1, 1300 / Math.max(rawW, rawH));

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = Math.max(1, Math.round(rawW * downscale));
      cropCanvas.height = Math.max(1, Math.round(rawH * downscale));
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) return;

      cropCtx.imageSmoothingEnabled = true;
      cropCtx.imageSmoothingQuality = 'high';
      cropCtx.drawImage(
        sourceCanvas,
        Math.round(left * scaleX),
        Math.round(top * scaleY),
        rawW,
        rawH,
        0,
        0,
        cropCanvas.width,
        cropCanvas.height
      );

      const webpUrl = cropCanvas.toDataURL('image/webp', 0.84);
      const dataUrl = webpUrl.startsWith('data:image/webp')
        ? webpUrl
        : cropCanvas.toDataURL('image/png');
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      onSnipCapture(dataUrl, pageNumber);
      return;
    }

    const minDist = activeTool === 'arrow' ? 14 : 10;
    if (Math.hypot(width, height) < minDist) return;

    const normRect: NormalizedRect =
      activeTool === 'arrow'
        ? {
            x: boxSnapshot.startX / dimensions.width,
            y: boxSnapshot.startY / dimensions.height,
            w: (boxSnapshot.currentX - boxSnapshot.startX) / dimensions.width,
            h: (boxSnapshot.currentY - boxSnapshot.startY) / dimensions.height,
          }
        : {
            x: left / dimensions.width,
            y: top / dimensions.height,
            w: width / dimensions.width,
            h: height / dimensions.height,
          };

    const labels: Record<'rect' | 'ellipse' | 'arrow', string> = {
      rect: `Rectangle on page ${pageNumber}`,
      ellipse: `Circle on page ${pageNumber}`,
      arrow: `Arrow on page ${pageNumber}`,
    };

    onCreateAnnotation({
      kind: activeTool,
      color: activeColor,
      quote: labels[activeTool],
      pageNumber,
      rects: [normRect],
    });
  };

  const previewBox = dragBox
    ? {
        left: Math.min(dragBox.startX, dragBox.currentX),
        top: Math.min(dragBox.startY, dragBox.currentY),
        width: Math.abs(dragBox.currentX - dragBox.startX),
        height: Math.abs(dragBox.currentY - dragBox.startY),
      }
    : null;

  const activePalette = ANNOTATION_COLORS[activeColor];
  const shapeAnns = pageAnnotations.filter(
    (a) => a.kind === 'rect' || a.kind === 'ellipse' || a.kind === 'arrow'
  );
  const textAnns = pageAnnotations.filter(
    (a) => a.kind === 'highlight' || a.kind === 'underline'
  );

  return (
    <div
      ref={containerRef}
      data-page-number={pageNumber}
      className="relative mx-auto mb-6 shadow-md bg-white rounded-sm overflow-hidden"
      style={{
        width: `${dimensions.width}px`,
        height: `${dimensions.height}px`,
        outline: isHighlighted ? '3px solid var(--accent)' : '1px solid var(--border-color)',
      }}
      onMouseUp={handleMouseUpText}
      onClick={() => {
        if (selectedAnnotationId) onSelectAnnotation(null);
      }}
    >
      {/* Off-screen pages completely unmount canvas, textLayer, and SVG nodes to keep DOM & GPU RAM minimal */}
      {isVisible && (
        <>
          <canvas ref={canvasRef} className="block select-none" />

          {textAnns.length > 0 && (
            <div className="pointer-events-none absolute inset-0 z-[1]">
              {textAnns.map((ann) => {
                const palette = ANNOTATION_COLORS[ann.color] || ANNOTATION_COLORS.amber;
                const isSelected = selectedAnnotationId === ann.id;
                return (
                  <React.Fragment key={ann.id}>
                    {ann.rects.map((r, idx) => (
                      <div
                        key={idx}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectAnnotation(isSelected ? null : ann.id);
                        }}
                        className="pointer-events-auto absolute cursor-pointer"
                        style={
                          ann.kind === 'highlight'
                            ? {
                                left: `${r.x * 100}%`,
                                top: `${r.y * 100}%`,
                                width: `${r.w * 100}%`,
                                height: `${r.h * 100}%`,
                                backgroundColor: palette.fill,
                                mixBlendMode: 'multiply',
                                borderRadius: '2px',
                                outline: isSelected ? `1.5px solid ${palette.stroke}` : 'none',
                              }
                            : {
                                left: `${r.x * 100}%`,
                                top: `${r.y * 100}%`,
                                width: `${r.w * 100}%`,
                                height: `${r.h * 100}%`,
                                borderBottom: `2.5px solid ${palette.stroke}`,
                                backgroundColor: isSelected ? palette.fill : 'transparent',
                              }
                        }
                        title={ann.quote || `${ann.kind} (click to remove)`}
                      />
                    ))}
                  </React.Fragment>
                );
              })}
            </div>
          )}

          <div
            ref={textLayerRef}
            className="textLayer"
            style={{
              pointerEvents: isOverlayTool ? 'none' : 'auto',
              cursor:
                activeTool === 'highlight' || activeTool === 'underline' ? 'text' : undefined,
            }}
          />

          {shapeAnns.length > 0 && (
            <svg
              width={dimensions.width}
              height={dimensions.height}
              viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
              className="pointer-events-none absolute inset-0 z-[3]"
            >
              <defs>
                {(Object.keys(ANNOTATION_COLORS) as AnnotationColor[]).map((col) => (
                  <marker
                    key={col}
                    id={`arrowhead-${pageNumber}-${col}`}
                    markerWidth="10"
                    markerHeight="8"
                    refX="8"
                    refY="4"
                    orient="auto"
                  >
                    <polygon points="0 0, 10 4, 0 8" fill={ANNOTATION_COLORS[col].stroke} />
                  </marker>
                ))}
              </defs>

              {shapeAnns.map((ann) => {
                const r = ann.rects[0];
                if (!r) return null;
                const palette = ANNOTATION_COLORS[ann.color] || ANNOTATION_COLORS.amber;
                const isSelected = selectedAnnotationId === ann.id;
                const strokeW = isSelected ? 3.5 : 2.5;

                if (ann.kind === 'rect') {
                  return (
                    <rect
                      key={ann.id}
                      x={r.x * dimensions.width}
                      y={r.y * dimensions.height}
                      width={Math.abs(r.w) * dimensions.width}
                      height={Math.abs(r.h) * dimensions.height}
                      rx={4}
                      fill={palette.fill}
                      fillOpacity={0.35}
                      stroke={palette.stroke}
                      strokeWidth={strokeW}
                      className="pointer-events-auto cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAnnotation(isSelected ? null : ann.id);
                      }}
                    />
                  );
                }

                if (ann.kind === 'ellipse') {
                  const cx = (r.x + Math.abs(r.w) / 2) * dimensions.width;
                  const cy = (r.y + Math.abs(r.h) / 2) * dimensions.height;
                  const rx = (Math.abs(r.w) / 2) * dimensions.width;
                  const ry = (Math.abs(r.h) / 2) * dimensions.height;
                  return (
                    <ellipse
                      key={ann.id}
                      cx={cx}
                      cy={cy}
                      rx={rx}
                      ry={ry}
                      fill={palette.fill}
                      fillOpacity={0.3}
                      stroke={palette.stroke}
                      strokeWidth={strokeW}
                      className="pointer-events-auto cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAnnotation(isSelected ? null : ann.id);
                      }}
                    />
                  );
                }

                const x1 = r.x * dimensions.width;
                const y1 = r.y * dimensions.height;
                const x2 = (r.x + r.w) * dimensions.width;
                const y2 = (r.y + r.h) * dimensions.height;
                return (
                  <g
                    key={ann.id}
                    className="pointer-events-auto cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectAnnotation(isSelected ? null : ann.id);
                    }}
                  >
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={14} />
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={palette.stroke}
                      strokeWidth={strokeW}
                      strokeLinecap="round"
                      markerEnd={`url(#arrowhead-${pageNumber}-${ann.color})`}
                    />
                  </g>
                );
              })}
            </svg>
          )}

          {pageAnnotations.map((ann) => {
            if (ann.id !== selectedAnnotationId || ann.rects.length === 0) return null;
            const r = ann.rects[0];
            const anchorX = Math.max(
              24,
              Math.min(dimensions.width - 70, (r.x + Math.max(0, r.w)) * dimensions.width)
            );
            const anchorY = Math.max(8, r.y * dimensions.height - 28);
            return (
              <button
                key={`del-${ann.id}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteAnnotation(ann.id);
                  onSelectAnnotation(null);
                }}
                className="absolute z-20 inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-lg hover:bg-red-600 cursor-pointer"
                style={{ left: anchorX, top: anchorY }}
              >
                <Trash2 className="h-3 w-3" />
                Delete
              </button>
            );
          })}

          {isOverlayTool && (
            <div
              className="absolute inset-0 z-10 cursor-crosshair select-none"
              style={{
                background: activeTool === 'snip' ? 'rgba(37, 99, 235, 0.04)' : 'transparent',
              }}
              onMouseDown={handleOverlayMouseDown}
              onMouseMove={handleOverlayMouseMove}
              onMouseUp={handleOverlayMouseUp}
              onMouseLeave={handleOverlayMouseUp}
            >
              {activeTool === 'snip' && previewBox && (
                <div
                  className="absolute border-2 border-blue-500 bg-blue-500/15 shadow-sm"
                  style={{
                    left: previewBox.left,
                    top: previewBox.top,
                    width: previewBox.width,
                    height: previewBox.height,
                  }}
                />
              )}

              {activeTool !== 'snip' && dragBox && previewBox && (
                <svg
                  width={dimensions.width}
                  height={dimensions.height}
                  className="pointer-events-none absolute inset-0"
                >
                  <defs>
                    <marker
                      id={`preview-arrow-${pageNumber}`}
                      markerWidth="10"
                      markerHeight="8"
                      refX="8"
                      refY="4"
                      orient="auto"
                    >
                      <polygon points="0 0, 10 4, 0 8" fill={activePalette.stroke} />
                    </marker>
                  </defs>
                  {activeTool === 'rect' && (
                    <rect
                      x={previewBox.left}
                      y={previewBox.top}
                      width={previewBox.width}
                      height={previewBox.height}
                      rx={4}
                      fill={activePalette.fill}
                      fillOpacity={0.35}
                      stroke={activePalette.stroke}
                      strokeWidth={2.5}
                      strokeDasharray="5 3"
                    />
                  )}
                  {activeTool === 'ellipse' && (
                    <ellipse
                      cx={previewBox.left + previewBox.width / 2}
                      cy={previewBox.top + previewBox.height / 2}
                      rx={previewBox.width / 2}
                      ry={previewBox.height / 2}
                      fill={activePalette.fill}
                      fillOpacity={0.3}
                      stroke={activePalette.stroke}
                      strokeWidth={2.5}
                      strokeDasharray="5 3"
                    />
                  )}
                  {activeTool === 'arrow' && (
                    <line
                      x1={dragBox.startX}
                      y1={dragBox.startY}
                      x2={dragBox.currentX}
                      y2={dragBox.currentY}
                      stroke={activePalette.stroke}
                      strokeWidth={2.5}
                      strokeLinecap="round"
                      markerEnd={`url(#preview-arrow-${pageNumber})`}
                    />
                  )}
                </svg>
              )}
            </div>
          )}
        </>
      )}

      <div className="absolute bottom-2 right-2 z-20 rounded px-2 py-0.5 text-[11px] font-medium bg-black/60 text-white/90 pointer-events-none">
        {pageNumber}
      </div>
    </div>
  );
}

export function PdfViewer({
  documentId,
  hasCachedText,
  needsLocalTextExtraction,
  zoom,
  onZoomChange,
  activeTool,
  activeColor,
  annotations,
  targetPage,
  onPageCount,
  onCurrentPageChange,
  extractPageTextRef,
  onSnipCapture,
  onCreateAnnotation,
  onDeleteAnnotation,
  onTextSelect,
  searchQuery = '',
  searchCaseSensitive = false,
  searchMatchIndex = 0,
  onSearchResultsChange,
}: PdfViewerProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [defaultAspectRatio, setDefaultAspectRatio] = useState<number>(11 / 8.5);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2]));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [highlightedPage, setHighlightedPage] = useState<number | null>(null);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const [pdfMatches, setPdfMatches] = useState<Array<{ pageNumber: number; indexInPage: number }>>([]);
  const textExtractedRef = useRef(false);
  const pageTextsCacheRef = useRef<Map<number, string>>(new Map());

  const [pinchPreviewRatio, setPinchPreviewRatio] = useState<number>(1);
  const zoomRef = useRef(zoom);
  const targetZoomRef = useRef(zoom);
  const gestureBaseZoomRef = useRef(zoom);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    zoomRef.current = zoom;
    targetZoomRef.current = zoom;
    setPinchPreviewRatio(1);
  }, [zoom]);

  // Expose on-demand single-page text extractor for Kokoro TTS (zero full-PDF RAM overhead)
  useEffect(() => {
    if (!extractPageTextRef) return;
    if (!pdf) {
      extractPageTextRef.current = null;
      return;
    }
    extractPageTextRef.current = async (pageNum: number) => {
      const clamped = Math.max(1, Math.min(pdf.numPages, pageNum));
      const page = await pdf.getPage(clamped);
      const tc = await page.getTextContent();
      return (tc.items as Array<{ str?: string }>)
        .map((item) => item.str || '')
        .join(' ')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    };
    return () => {
      extractPageTextRef.current = null;
    };
  }, [pdf, extractPageTextRef]);

  // Clear lazy page text search cache when switching PDFs
  useEffect(() => {
    pageTextsCacheRef.current.clear();
    setPdfMatches([]);
  }, [documentId]);

  // Multi-page PDF Find (Cmd+F): lazily scans page text only when user searches
  useEffect(() => {
    let cancelled = false;
    const needle = searchQuery.trim();
    if (!pdf || !needle) {
      setPdfMatches([]);
      onSearchResultsChange?.(0, false);
      return;
    }

    const compareNeedle = searchCaseSensitive ? needle : needle.toLowerCase();

    async function runSearch() {
      if (!pdf) return;
      onSearchResultsChange?.(0, true);
      const found: Array<{ pageNumber: number; indexInPage: number }> = [];

      for (let p = 1; p <= pdf.numPages; p++) {
        if (cancelled) return;
        let pageText = pageTextsCacheRef.current.get(p);
        if (pageText === undefined) {
          try {
            const page = await pdf.getPage(p);
            const tc = await page.getTextContent();
            pageText = (tc.items as Array<{ str?: string }>)
              .map((item) => item.str || '')
              .join('\n');
            pageTextsCacheRef.current.set(p, pageText);
            page.cleanup();
          } catch {
            pageText = '';
          }
        }
        const hay = searchCaseSensitive ? pageText : pageText.toLowerCase();
        let idx = hay.indexOf(compareNeedle, 0);
        let inPageIdx = 0;
        while (idx !== -1) {
          found.push({ pageNumber: p, indexInPage: inPageIdx });
          inPageIdx += 1;
          idx = hay.indexOf(compareNeedle, idx + compareNeedle.length);
        }
      }

      if (!cancelled) {
        setPdfMatches(found);
        onSearchResultsChange?.(found.length, false);
      }
    }

    const timer = window.setTimeout(() => {
      void runSearch();
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pdf, searchQuery, searchCaseSensitive, onSearchResultsChange]);

  const activePdfMatch =
    pdfMatches.length > 0
      ? pdfMatches[((searchMatchIndex % pdfMatches.length) + pdfMatches.length) % pdfMatches.length]
      : null;

  // Scroll to the page containing the active PDF match only when that page isn't already mounted;
  // for already-visible pages, PdfPageCard centers the exact active <mark> without a scroll race.
  useEffect(() => {
    if (!activePdfMatch) return;
    if (!visiblePages.has(activePdfMatch.pageNumber)) {
      const el = pageElementsRef.current.get(activePdfMatch.pageNumber);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activePdfMatch?.pageNumber, activePdfMatch?.indexInPage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Single shared IntersectionObserver with tight 300px margin (visible page + 1 neighbor)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !pdf) return;

    const obs = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const num = Number((entry.target as HTMLElement).dataset.pageNumber);
            if (!num) continue;
            if (entry.isIntersecting && !next.has(num)) {
              next.add(num);
              changed = true;
            } else if (!entry.isIntersecting && next.has(num)) {
              next.delete(num);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root: container, rootMargin: '120px 0px' }
    );

    observerRef.current = obs;
    pageElementsRef.current.forEach((el) => obs.observe(el));

    return () => {
      obs.disconnect();
      observerRef.current = null;
    };
  }, [pdf]);

  const registerElement = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    const prev = pageElementsRef.current.get(pageNumber);
    if (prev && observerRef.current) {
      observerRef.current.unobserve(prev);
    }
    if (el) {
      pageElementsRef.current.set(pageNumber, el);
      observerRef.current?.observe(el);
    } else {
      pageElementsRef.current.delete(pageNumber);
    }
  }, []);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, AnnotationRecord[]>();
    for (const ann of annotations) {
      if (!ann.page_number) continue;
      const list = map.get(ann.page_number) || [];
      list.push(ann);
      map.set(ann.page_number, list);
    }
    return map;
  }, [annotations]);

  // Smooth macOS Trackpad Pinch-to-Zoom — supports BOTH WebKit GestureEvent (WKWebView/Safari) and Wheel+ctrlKey
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !pdf) return;

    const scheduleCommit = () => {
      if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
      commitTimerRef.current = setTimeout(() => {
        const committed = Number(targetZoomRef.current.toFixed(2));
        setPinchPreviewRatio(1);
        if (Math.abs(committed - zoomRef.current) >= 0.01) {
          onZoomChange(committed);
        }
      }, 110);
    };

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.01);
      const nextZoom = Math.max(0.5, Math.min(3.0, targetZoomRef.current * factor));
      targetZoomRef.current = nextZoom;
      setPinchPreviewRatio(nextZoom / zoomRef.current);
      scheduleCommit();
    };

    const handleGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseZoomRef.current = targetZoomRef.current;
    };

    const handleGestureChange = (e: Event) => {
      e.preventDefault();
      const scale = (e as unknown as { scale?: number }).scale || 1;
      const nextZoom = Math.max(0.5, Math.min(3.0, gestureBaseZoomRef.current * scale));
      targetZoomRef.current = nextZoom;
      setPinchPreviewRatio(nextZoom / zoomRef.current);
      scheduleCommit();
    };

    const handleGestureEnd = (e: Event) => {
      e.preventDefault();
      scheduleCommit();
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    container.addEventListener('gesturestart', handleGestureStart, { passive: false });
    container.addEventListener('gesturechange', handleGestureChange, { passive: false });
    container.addEventListener('gestureend', handleGestureEnd, { passive: false });

    return () => {
      container.removeEventListener('wheel', handleWheel);
      container.removeEventListener('gesturestart', handleGestureStart);
      container.removeEventListener('gesturechange', handleGestureChange);
      container.removeEventListener('gestureend', handleGestureEnd);
      if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
    };
  }, [pdf, onZoomChange]);

  useEffect(() => {
    let active = true;
    let loadedDoc: PDFDocumentProxy | null = null;
    textExtractedRef.current = Boolean(hasCachedText);

    async function loadPdf() {
      setLoading(true);
      setError(null);
      setPdf(null);
      setVisiblePages(new Set([1, 2]));
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

        const loadingTask = pdfjs.getDocument({
          url: `/api/documents/${documentId}/file`,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
          useSystemFonts: true,
          isEvalSupported: false,
        });
        const doc = await loadingTask.promise;
        if (!active) {
          await doc.destroy();
          return;
        }

        // Sample page 1 aspect ratio so off-screen page placeholders have exact height
        try {
          const p1 = await doc.getPage(1);
          const vp1 = p1.getViewport({ scale: 1 });
          if (vp1.width > 0 && vp1.height > 0) {
            setDefaultAspectRatio(vp1.height / vp1.width);
          }
          p1.cleanup();
        } catch {
          // use default letter aspect ratio
        }

        loadedDoc = doc;
        setPdf(doc);
        onPageCount?.(doc.numPages);
        onCurrentPageChange?.(1);

        fetch(`/api/documents/${documentId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ page_count: doc.numPages }),
        }).catch(() => {});
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load PDF document.');
      } finally {
        if (active) setLoading(false);
      }
    }

    loadPdf();

    return () => {
      active = false;
      loadedDoc?.cleanup().catch(() => {});
      loadedDoc?.destroy().catch(() => {});
      import('pdfjs-dist')
        .then((m) => m.TextLayer.cleanup())
        .catch(() => {});
    };
  }, [documentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy on-demand PDF text extraction: ONLY runs when a local llama.cpp model is active and text isn't cached yet,
  // calling page.cleanup() on every page immediately so PDF.js worker memory never balloons!
  useEffect(() => {
    if (!pdf || !needsLocalTextExtraction || hasCachedText || textExtractedRef.current) return;
    textExtractedRef.current = true;
    let active = true;

    (async () => {
      try {
        const maxPages = Math.min(pdf.numPages, 100);
        const chunks: string[] = [];
        for (let p = 1; p <= maxPages; p++) {
          if (!active) return;
          const page = await pdf.getPage(p);
          const tc = await page.getTextContent();
          const pageStr = tc.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          page.cleanup();
          if (pageStr) {
            chunks.push(`--- Page ${p} ---\n${pageStr}`);
          }
        }
        if (active && chunks.length > 0) {
          await fetch(`/api/documents/${documentId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content_text: chunks.join('\n\n') }),
          });
        }
      } catch {
        textExtractedRef.current = false;
      }
    })();

    return () => {
      active = false;
    };
  }, [pdf, documentId, hasCachedText, needsLocalTextExtraction]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !pdf) return;

    const handleScroll = () => {
      const containerTop = container.getBoundingClientRect().top;
      let closestPage = 1;
      let minDist = Infinity;
      pageElementsRef.current.forEach((el, num) => {
        const dist = Math.abs(el.getBoundingClientRect().top - containerTop - 40);
        if (dist < minDist) {
          minDist = dist;
          closestPage = num;
        }
      });
      onCurrentPageChange?.(closestPage);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [pdf, onCurrentPageChange]);

  useEffect(() => {
    if (!targetPage) return;
    const el = pageElementsRef.current.get(targetPage.page);
    if (el) {
      setVisiblePages((prev) => new Set([...prev, targetPage.page]));
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setHighlightedPage(targetPage.page);
      const t = setTimeout(() => setHighlightedPage(null), 1800);
      return () => clearTimeout(t);
    }
  }, [targetPage]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading PDF...
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div
          className="max-w-md rounded-xl border p-4 text-sm text-red-500"
          style={{ borderColor: 'var(--border-color)', background: 'var(--bg-elevated)' }}
        >
          {error}
        </div>
      </div>
    );
  }

  if (!pdf) return null;

  const toolBanner: Record<Exclude<PdfTool, 'select'>, { icon: React.ReactNode; text: string }> = {
    snip: {
      icon: <Scissors className="h-3.5 w-3.5" />,
      text: 'Snip mode — drag a box over any chart, formula, or image to ask in chat (Esc to exit)',
    },
    highlight: {
      icon: <Highlighter className="h-3.5 w-3.5" />,
      text: 'Highlight mode — select text to highlight it immediately (Esc to exit)',
    },
    underline: {
      icon: <Underline className="h-3.5 w-3.5" />,
      text: 'Underline mode — select text to underline it immediately (Esc to exit)',
    },
    rect: {
      icon: <Square className="h-3.5 w-3.5" />,
      text: 'Rectangle mode — drag on any page to draw a box (Esc to exit)',
    },
    ellipse: {
      icon: <Circle className="h-3.5 w-3.5" />,
      text: 'Circle mode — drag on any page to draw an ellipse (Esc to exit)',
    },
    arrow: {
      icon: <ArrowUpRight className="h-3.5 w-3.5" />,
      text: 'Arrow mode — drag from start to target on any page (Esc to exit)',
    },
  };

  return (
    <div
      ref={scrollContainerRef}
      className="relative h-full overflow-auto px-4 py-6"
      style={{ background: 'var(--pdf-backdrop)' }}
    >
      {activeTool !== 'select' && (
        <div
          className="sticky top-2 z-30 mx-auto mb-4 flex w-fit items-center gap-2 rounded-full px-4 py-1.5 text-xs font-medium text-white shadow-lg"
          style={{
            background:
              activeTool === 'snip'
                ? 'var(--accent)'
                : ANNOTATION_COLORS[activeColor].stroke,
          }}
        >
          {toolBanner[activeTool].icon}
          {toolBanner[activeTool].text}
        </div>
      )}

      <div
        style={{
          transform: pinchPreviewRatio !== 1 ? `scale(${pinchPreviewRatio})` : undefined,
          transformOrigin: 'top center',
          willChange: pinchPreviewRatio !== 1 ? 'transform' : undefined,
        }}
      >
        {Array.from({ length: pdf.numPages }, (_, i) => i + 1).map((pageNum) => (
          <PdfPageCard
            key={`${documentId}-${pageNum}`}
            pdf={pdf}
            pageNumber={pageNum}
            isVisible={visiblePages.has(pageNum)}
            defaultAspectRatio={defaultAspectRatio}
            zoom={zoom}
            activeTool={activeTool}
            activeColor={activeColor}
            pageAnnotations={annotationsByPage.get(pageNum) || []}
            isHighlighted={highlightedPage === pageNum}
            selectedAnnotationId={selectedAnnotationId}
            onSelectAnnotation={setSelectedAnnotationId}
            onSnipCapture={onSnipCapture}
            onCreateAnnotation={onCreateAnnotation}
            onDeleteAnnotation={onDeleteAnnotation}
            onTextSelect={onTextSelect}
            registerElement={registerElement}
            searchQuery={searchQuery}
            searchCaseSensitive={searchCaseSensitive}
            activeMatchIndexInPage={
              activePdfMatch && activePdfMatch.pageNumber === pageNum
                ? activePdfMatch.indexInPage
                : null
            }
          />
        ))}
      </div>
    </div>
  );
}
