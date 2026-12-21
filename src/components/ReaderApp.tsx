'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  BookmarkPlus,
  Circle,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  Highlighter,
  KeyRound,
  Link2,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  MousePointer2,
  PanelLeft,
  PanelRight,
  Scissors,
  Search,
  Settings,
  Sparkles,
  Square,
  Type,
  Underline,
  Upload,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ArticleViewer } from '@/components/ArticleViewer';
import { BudgetPopover } from '@/components/BudgetPopover';
import { ChatPanel } from '@/components/ChatPanel';
import { FindBar } from '@/components/FindBar';
import { ImmersiveControls } from '@/components/ImmersiveControls';
import { LibrarySidebar } from '@/components/LibrarySidebar';
import { ANNOTATION_COLORS, PdfViewer, type PdfTool } from '@/components/PdfViewer';
import { SelectionPopover } from '@/components/SelectionPopover';
import { SettingsModal } from '@/components/SettingsModal';
import { TtsPlayerBar } from '@/components/TtsPlayerBar';
import { useKokoroTts } from '@/lib/kokoroTts';
import type {
  AnnotationColor,
  AnnotationKind,
  AnnotationRecord,
  AppSettings,
  DocumentRecord,
  DocumentSummary,
  ImmersiveSettings,
  MessageAttachment,
  MessageRecord,
  ModelInfo,
  NormalizedRect,
  UsageSummary,
} from '@/types';

const EMPTY_ANNOTATIONS: AnnotationRecord[] = [];

const DEFAULT_IMMERSIVE_SETTINGS: ImmersiveSettings = {
  immersiveMode: false,
  theme: 'paper',
  font: 'serif',
  fontSize: 18,
  lineHeight: 1.75,
  maxWidth: 68,
  paragraphFocus: false,
};

const DEFAULT_APP_SETTINGS: AppSettings = {
  llamaEnabled: true,
  llamaBaseUrl: 'http://127.0.0.1:8080',
  llamaApiKey: '',
  budgetLimitEur: 3.0,
  usdToEurRate: 0.92,
};

const STORAGE_KEY = 'gemini-reader-settings-v1';
const LAYOUT_STORAGE_KEY = 'gemini-reader-layout-v1';

interface ElectronBridge {
  isMacDesktop?: boolean;
  onMenuAction?: (cb: (action: string) => void) => () => void;
  onDocumentImported?: (cb: (doc: { id: string; title: string }) => void) => () => void;
  showNotification?: (title: string, body: string) => Promise<void>;
  startWindowDrag?: () => void;
  saveBundle?: (
    documentId: string,
    defaultFilename: string
  ) => Promise<{ saved: boolean; canceled?: boolean; filePath?: string; error?: string }>;
}

interface LlamaStatus {
  enabled: boolean;
  connected: boolean;
  baseUrl: string;
  count: number;
  error: string | null;
}

interface InlineLinkPage {
  id: string;
  title: string;
  source_url: string;
  content_html: string;
  content_text: string;
  byline: string | null;
  site_name: string | null;
  excerpt: string;
}

export function ReaderApp() {
  const [isMacDesktop, setIsMacDesktop] = useState(false);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [inlineLinkStack, setInlineLinkStack] = useState<InlineLinkPage[]>([]);
  const [loadingInlineLink, setLoadingInlineLink] = useState(false);
  const originalScrollTopRef = useRef<number>(0);
  const [restoreScrollTop, setRestoreScrollTop] = useState<number>(0);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [importing, setImporting] = useState(false);

  // Config, Budget & Models
  const [apiConfigured, setApiConfigured] = useState(true);
  const [maskedKey, setMaskedKey] = useState<string | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [llamaStatus, setLlamaStatus] = useState<LlamaStatus | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [budgetBannerDismissed, setBudgetBannerDismissed] = useState(false);
  const notifiedBudgetMonthRef = useRef<string | null>(null);

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('gemini-2.5-flash');

  // Layout & Resizable Panes State
  const [showLibrary, setShowLibrary] = useState(true);
  const [showChat, setShowChat] = useState(true);
  const [libraryWidth, setLibraryWidth] = useState(256);
  const [chatWidth, setChatWidth] = useState(400);
  const [activeResizer, setActiveResizer] = useState<'left' | 'right' | null>(null);

  const [showAppearance, setShowAppearance] = useState(false);
  const [showBudget, setShowBudget] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<ImmersiveSettings>(DEFAULT_IMMERSIVE_SETTINGS);

  // PDF & Annotation tool state
  const [pdfZoom, setPdfZoom] = useState(1.0);
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [pdfCurrentPage, setPdfCurrentPage] = useState<number>(1);
  const [targetPage, setTargetPage] = useState<{ page: number; seq: number } | null>(null);
  const [activeTool, setActiveTool] = useState<PdfTool>('select');
  const [activeColor, setActiveColor] = useState<AnnotationColor>('amber');

  // Selection & Multimodal Chat composer state
  const [selection, setSelection] = useState<{
    text: string;
    pageNumber: number | null;
    rects?: NormalizedRect[];
    rect: { x: number; y: number };
  } | null>(null);
  const [pendingQuote, setPendingQuote] = useState<{ text: string; pageNumber: number | null } | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<MessageAttachment[]>([]);
  const [draftPrompt, setDraftPrompt] = useState('');

  // Welcome state inputs + toast
  const [welcomeUrl, setWelcomeUrl] = useState('');
  const [toast, setToast] = useState<{ type: 'info' | 'error' | 'warning'; text: string } | null>(null);
  const welcomeFileRef = useRef<HTMLInputElement | null>(null);
  const appearanceRef = useRef<HTMLDivElement | null>(null);
  const budgetRef = useRef<HTMLDivElement | null>(null);
  const pdfExtractPageTextRef = useRef<((pageNumber: number) => Promise<string>) | null>(null);

  // Built-in Kokoro-82M (af_heart) local Web Worker TTS
  const tts = useKokoroTts();

  // In-document Find (Cmd+F) state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findTotal, setFindTotal] = useState(0);
  const [findIndex, setFindIndex] = useState(0);
  const [findSearching, setFindSearching] = useState(false);
  const [findFocusSeq, setFindFocusSeq] = useState(0);

  const openFindBar = useCallback(() => {
    setFindOpen(true);
    setFindFocusSeq((s) => s + 1);
  }, []);

  const closeFindBar = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindTotal(0);
    setFindIndex(0);
    setFindSearching(false);
  }, []);

  const handleFindQueryChange = useCallback((next: string) => {
    setFindQuery(next);
    setFindIndex(0);
  }, []);

  const handleFindNext = useCallback(() => {
    setFindIndex((prev) => (findTotal > 0 ? (prev + 1) % findTotal : 0));
  }, [findTotal]);

  const handleFindPrev = useCallback(() => {
    setFindIndex((prev) => (findTotal > 0 ? (prev - 1 + findTotal) % findTotal : 0));
  }, [findTotal]);

  const handleArticleSearchResults = useCallback((total: number) => {
    setFindTotal(total);
    setFindSearching(false);
    setFindIndex((prev) => (total === 0 ? 0 : Math.min(prev, total - 1)));
  }, []);

  const handlePdfSearchResults = useCallback((total: number, searching: boolean) => {
    setFindSearching(searching);
    if (!searching) {
      setFindTotal(total);
      setFindIndex((prev) => (total === 0 ? 0 : Math.min(prev, total - 1)));
    }
  }, []);

  const showToast = useCallback(
    (text: string, type: 'info' | 'error' | 'warning' = 'info') => {
      setToast({ text, type });
      setTimeout(() => {
        setToast((prev) => (prev?.text === text ? null : prev));
      }, 4200);
    },
    []
  );

  // Load persisted Immersive & Layout widths from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ImmersiveSettings>;
        setSettings((prev) => ({ ...prev, ...parsed }));
      }
      const rawLayout = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (rawLayout) {
        const parsed = JSON.parse(rawLayout) as {
          libraryWidth?: number;
          chatWidth?: number;
          showLibrary?: boolean;
        };
        if (typeof parsed.libraryWidth === 'number') {
          setLibraryWidth(Math.max(190, Math.min(440, parsed.libraryWidth)));
        }
        if (typeof parsed.chatWidth === 'number') {
          setChatWidth(Math.max(280, Math.min(760, parsed.chatWidth)));
        }
        if (typeof parsed.showLibrary === 'boolean') {
          setShowLibrary(parsed.showLibrary);
        }
      }
    } catch {
      // ignore invalid storage
    }
  }, []);

  const persistLayout = useCallback((patch: { libraryWidth?: number; chatWidth?: number; showLibrary?: boolean }) => {
    try {
      const prev = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) || '{}') as Record<string, unknown>;
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch {
      // ignore
    }
  }, []);

  const updateSettings = useCallback((next: ImmersiveSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const triggerBudgetAlertIfNeeded = useCallback(
    (nextUsage: UsageSummary) => {
      if (!nextUsage.budgetExceeded) return;
      const now = new Date();
      const monthKey = `${now.getFullYear()}-${now.getMonth() + 1}-${nextUsage.budgetLimitEur}`;
      if (notifiedBudgetMonthRef.current === monthKey) return;
      notifiedBudgetMonthRef.current = monthKey;
      setBudgetBannerDismissed(false);

      const title = `Gemini API Spend Exceeded €${nextUsage.budgetLimitEur.toFixed(2)}`;
      const body = `Estimated monthly Gemini API spend reached €${nextUsage.monthEstimatedCostEur.toFixed(2)}. You can review usage in Settings or switch to a local llama.cpp model.`;

      showToast(body, 'warning');

      const bridge = (window as unknown as { electronAPI?: ElectronBridge }).electronAPI;
      if (bridge?.showNotification) {
        bridge.showNotification(title, body).catch(() => {});
      } else if (typeof Notification !== 'undefined') {
        if (Notification.permission === 'granted') {
          new Notification(title, { body });
        } else if (Notification.permission === 'default') {
          Notification.requestPermission().then((perm) => {
            if (perm === 'granted') new Notification(title, { body });
          });
        }
      }
    },
    [showToast, closeFindBar]
  );

  const refreshUsageOnly = useCallback(async () => {
    try {
      const cfgRes = await fetch('/api/config');
      const cfg = (await cfgRes.json()) as {
        configured: boolean;
        maskedKey: string | null;
        settings: AppSettings;
        usage: UsageSummary;
      };
      setApiConfigured(cfg.configured);
      setMaskedKey(cfg.maskedKey);
      if (cfg.settings) setAppSettings(cfg.settings);
      if (cfg.usage) {
        setUsage(cfg.usage);
        triggerBudgetAlertIfNeeded(cfg.usage);
      }
    } catch {
      // ignore
    }
  }, [triggerBudgetAlertIfNeeded]);

  const refreshConfigAndModels = useCallback(async () => {
    try {
      await refreshUsageOnly();

      const modRes = await fetch('/api/models');
      const modData = (await modRes.json()) as {
        models?: ModelInfo[];
        llamaStatus?: LlamaStatus;
      };
      if (modData.llamaStatus) setLlamaStatus(modData.llamaStatus);
      if (modData.models && modData.models.length > 0) {
        setModels(modData.models);
        setSelectedModel((prev) => {
          // Never silently override a chosen local model back to Gemini if llama-server was briefly busy
          if (prev.startsWith('llama::')) return prev;
          return modData.models!.some((m) => m.id === prev) ? prev : modData.models![0].id;
        });
      }
    } catch {
      // ignore initial load error
    }
  }, [refreshUsageOnly]);

  const refreshDocuments = useCallback(async () => {
    try {
      const res = await fetch('/api/documents');
      const data = (await res.json()) as { documents?: DocumentSummary[] };
      if (data.documents) setDocuments(data.documents);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    refreshConfigAndModels();
    refreshDocuments();
  }, [refreshConfigAndModels, refreshDocuments]);

  // Pane Drag Resizing Handlers
  const startLeftResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = libraryWidth;
    setActiveResizer('left');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      const next = Math.max(190, Math.min(440, startW + (ev.clientX - startX)));
      setLibraryWidth(next);
    };

    const onMouseUp = (ev: MouseEvent) => {
      const finalW = Math.max(190, Math.min(440, startW + (ev.clientX - startX)));
      setActiveResizer(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      persistLayout({ libraryWidth: finalW });
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const startRightResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = chatWidth;
    setActiveResizer('right');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      const maxAllowed = Math.max(360, Math.min(760, window.innerWidth - 360));
      const next = Math.max(280, Math.min(maxAllowed, startW - (ev.clientX - startX)));
      setChatWidth(next);
    };

    const onMouseUp = (ev: MouseEvent) => {
      const maxAllowed = Math.max(360, Math.min(760, window.innerWidth - 360));
      const finalW = Math.max(280, Math.min(maxAllowed, startW - (ev.clientX - startX)));
      setActiveResizer(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      persistLayout({ chatWidth: finalW });
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const toggleLibraryPanel = useCallback(() => {
    setShowLibrary((prev) => {
      const next = !prev;
      persistLayout({ showLibrary: next });
      return next;
    });
  }, [persistLayout]);

  const openDocument = useCallback(
    async (id: string) => {
      closeFindBar();
      setLoadingDoc(true);
      setSelection(null);
      setInlineLinkStack([]);
      originalScrollTopRef.current = 0;
      setRestoreScrollTop(0);
      setActiveTool('select');
      setPendingQuote(null);
      setPendingAttachments([]);
      setPdfPageCount(null);
      setPdfCurrentPage(1);
      setTargetPage(null);
      try {
        const res = await fetch(`/api/documents/${id}`);
        const data = (await res.json()) as {
          document?: DocumentRecord;
          messages?: MessageRecord[];
          annotations?: AnnotationRecord[];
          error?: string;
        };
        if (!res.ok || !data.document) {
          throw new Error(data.error || 'Could not load document.');
        }
        setActiveDoc(data.document);
        setMessages(data.messages || []);
        setAnnotations(data.annotations || []);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to open document.', 'error');
      } finally {
        setLoadingDoc(false);
      }
    },
    [showToast, closeFindBar]
  );

  const handleUploadFile = async (file: File) => {
    setImporting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/documents', { method: 'POST', body: form });
      const data = (await res.json()) as { document?: DocumentRecord; error?: string };
      if (!res.ok || !data.document) {
        throw new Error(data.error || 'Failed to upload file.');
      }
      await refreshDocuments();
      await openDocument(data.document.id);
      showToast(`Imported "${data.document.title}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleImportUrl = async (url: string) => {
    setImporting(true);
    try {
      const res = await fetch('/api/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = (await res.json()) as { document?: DocumentRecord; error?: string };
      if (!res.ok || !data.document) {
        throw new Error(data.error || 'Failed to import webpage.');
      }
      await refreshDocuments();
      await openDocument(data.document.id);
      showToast(`Imported "${data.document.title}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'URL import failed.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleCloseViewer = useCallback(() => {
    closeFindBar();
    tts.stop();
    setActiveDoc(null);
    setInlineLinkStack([]);
    originalScrollTopRef.current = 0;
    setRestoreScrollTop(0);
    setMessages([]);
    setAnnotations([]);
    setSelection(null);
    setActiveTool('select');
    setPendingQuote(null);
    setPendingAttachments([]);
    if (settings.immersiveMode) {
      updateSettings({ ...settings, immersiveMode: false });
    }
  }, [settings, updateSettings, closeFindBar, tts]);

  const handleOpenLinkInApp = useCallback(
    async (url: string) => {
      if (loadingInlineLink || importing) return;
      setSelection(null);
      setLoadingInlineLink(true);
      try {
        const res = await fetch('/api/preview-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        });
        const data = (await res.json()) as {
          isPdf?: boolean;
          url?: string;
          page?: Omit<InlineLinkPage, 'id'>;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Could not load linked webpage.');
        }

        // Direct PDF URLs open cleanly in the PDF viewer
        if (data.isPdf) {
          setLoadingInlineLink(false);
          await handleImportUrl(data.url || url);
          return;
        }

        if (!data.page) {
          throw new Error('No readable content returned for that link.');
        }

        const entry: InlineLinkPage = {
          id: `inline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          ...data.page,
        };
        // Keep stack capped at 6 hops to keep RAM tiny
        setInlineLinkStack((prev) => [...prev.slice(-5), entry]);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not load linked page.', 'error');
      } finally {
        setLoadingInlineLink(false);
      }
    },
    [loadingInlineLink, importing, showToast] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const handleInlineBack = useCallback(() => {
    setSelection(null);
    setInlineLinkStack((prev) => {
      const next = prev.slice(0, -1);
      if (next.length === 0) {
        setRestoreScrollTop(originalScrollTopRef.current);
      }
      return next;
    });
  }, []);

  const handleReturnToOriginal = useCallback(() => {
    setSelection(null);
    setInlineLinkStack([]);
    setRestoreScrollTop(originalScrollTopRef.current);
  }, []);

  const handleDeleteDocument = async (id: string) => {
    try {
      const res = await fetch(`/api/documents/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Failed to delete document.');
      }
      if (activeDoc?.id === id) {
        closeFindBar();
        tts.stop();
        setActiveDoc(null);
        setMessages([]);
        setAnnotations([]);
        setInlineLinkStack([]);
        setSelection(null);
      }
      await refreshDocuments();
      showToast('Document deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete document.', 'error');
    }
  };

  const handleJumpToPage = useCallback((page: number) => {
    setTargetPage((prev) => ({ page, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleSnipCapture = useCallback(
    (dataUrl: string, pageNumber: number) => {
      setActiveTool('select');
      setPendingAttachments((prev) => [
        ...prev,
        {
          type: 'image',
          mimeType: dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/png',
          dataUrl,
          label: `Page ${pageNumber} snip`,
          pageNumber,
        },
      ]);
      setShowChat(true);
      showToast(`Captured region from page ${pageNumber} — ask about it in chat.`);
    },
    [showToast, closeFindBar]
  );

  const handleArticleImageAsk = useCallback(
    (dataUrl: string, label?: string) => {
      setPendingAttachments((prev) => [
        ...prev,
        {
          type: 'image',
          mimeType: dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/png',
          dataUrl,
          label: label || 'Document image',
        },
      ]);
      setShowChat(true);
      showToast('Attached image to chat.');
    },
    [showToast, closeFindBar]
  );

  const handleAskInChat = useCallback(
    (quote: string, pageNumber: number | null, initialPrompt?: string) => {
      setPendingQuote({ text: quote, pageNumber });
      if (initialPrompt) {
        setDraftPrompt(initialPrompt);
      }
      setShowChat(true);
    },
    []
  );

  const handleSpeakSelection = useCallback(
    (text: string, pageNumber: number | null, customLabel?: string) => {
      const label = customLabel || (pageNumber ? `Selection (p. ${pageNumber})` : 'Selection');
      const ok = tts.speak(text, label);
      if (!ok) {
        showToast('No readable text found.', 'warning');
      }
    },
    [showToast, tts]
  );

  const handleListenCurrentPage = useCallback(async () => {
    if (!activeDoc) return;
    if (tts.state.status === 'playing' || tts.state.status === 'paused') {
      tts.togglePlayPause();
      return;
    }

    if (inlineLinkStack.length > 0) {
      const activeLink = inlineLinkStack[inlineLinkStack.length - 1];
      const ok = tts.speak(activeLink.content_text || '', activeLink.title || 'Linked Page');
      if (!ok) showToast('No readable text found on this webpage.', 'warning');
      return;
    }

    if (activeDoc.type === 'pdf') {
      try {
        const pageText = pdfExtractPageTextRef.current
          ? await pdfExtractPageTextRef.current(pdfCurrentPage)
          : '';
        if (!pageText.trim()) {
          showToast(`No selectable text found on page ${pdfCurrentPage} (scanned PDF?).`, 'warning');
          return;
        }
        tts.speak(pageText, `Page ${pdfCurrentPage} · ${activeDoc.title}`);
      } catch {
        showToast(`Could not extract text from page ${pdfCurrentPage}.`, 'error');
      }
      return;
    }

    const ok = tts.speak(activeDoc.content_text || '', activeDoc.title);
    if (!ok) {
      showToast('No readable text found in this document.', 'warning');
    }
  }, [activeDoc, inlineLinkStack, pdfCurrentPage, showToast, tts]);

  const handleCreateAnnotation = useCallback(
    async (payload: {
      kind: AnnotationKind;
      color: AnnotationColor;
      quote: string;
      pageNumber: number | null;
      rects?: NormalizedRect[];
    }) => {
      if (!activeDoc) return;
      try {
        const res = await fetch(`/api/documents/${activeDoc.id}/annotations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: payload.kind,
            color: payload.color,
            quote: payload.quote,
            pageNumber: payload.pageNumber,
            rects: payload.rects || [],
          }),
        });
        const data = (await res.json()) as { annotation?: AnnotationRecord };
        if (res.ok && data.annotation) {
          setAnnotations((prev) => [data.annotation!, ...prev]);
        }
      } catch {
        showToast('Failed to save annotation.', 'error');
      }
    },
    [activeDoc, showToast]
  );

  const handleDeleteAnnotation = useCallback(
    async (annotationId: string) => {
      if (!activeDoc) return;
      await fetch(
        `/api/documents/${activeDoc.id}/annotations?annotationId=${encodeURIComponent(annotationId)}`,
        { method: 'DELETE' }
      );
      setAnnotations((prev) => prev.filter((a) => a.id !== annotationId));
    },
    [activeDoc]
  );

  const handleSaveBundle = useCallback(async () => {
    if (!activeDoc) {
      showToast('Open a document first to save a .greader bundle.', 'warning');
      return;
    }
    const safeName =
      activeDoc.title
        .replace(/[^a-zA-Z0-9._\-\s]/g, '')
        .trim()
        .replace(/\s+/g, '_')
        .slice(0, 80) || 'document';
    const defaultFilename = `${safeName}.greader`;

    const bridge = (window as unknown as { electronAPI?: ElectronBridge }).electronAPI;
    if (bridge?.saveBundle) {
      try {
        const res = await bridge.saveBundle(activeDoc.id, defaultFilename);
        if (res.saved) {
          showToast(`Saved portable bundle (${defaultFilename}) with document, annotations & chat.`);
        } else if (res.error) {
          showToast(res.error, 'error');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to save bundle.', 'error');
      }
      return;
    }

    // Browser download fallback
    const link = document.createElement('a');
    link.href = `/api/documents/${activeDoc.id}/bundle`;
    link.download = defaultFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast(`Exported ${defaultFilename}`);
  }, [activeDoc, showToast]);

  // Detect Electron macOS desktop shell & listen to native macOS menu actions
  useEffect(() => {
    const bridge = (window as unknown as { electronAPI?: ElectronBridge }).electronAPI;
    if (bridge?.isMacDesktop) {
      setIsMacDesktop(true);
    }
    if (!bridge?.onMenuAction) return;
    return bridge.onMenuAction((action) => {
      if (action === 'open-settings') {
        setShowSettings(true);
      } else if (action === 'toggle-library') {
        toggleLibraryPanel();
      } else if (action === 'toggle-immersive') {
        setSettings((prev) => {
          const next = { ...prev, immersiveMode: !prev.immersiveMode };
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          } catch {
            // ignore
          }
          if (next.immersiveMode) setShowChat(false);
          return next;
        });
      } else if (action === 'open-file') {
        welcomeFileRef.current?.click();
      } else if (action === 'save-bundle') {
        handleSaveBundle();
      } else if (action === 'open-find') {
        if (activeDoc) openFindBar();
      } else if (action === 'zoom-in') {
        setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)));
        setSettings((prev) => ({ ...prev, fontSize: Math.min(32, prev.fontSize + 1) }));
      } else if (action === 'zoom-out') {
        setPdfZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)));
        setSettings((prev) => ({ ...prev, fontSize: Math.max(12, prev.fontSize - 1) }));
      } else if (action === 'zoom-reset') {
        setPdfZoom(1.0);
        setSettings((prev) => ({ ...prev, fontSize: 18 }));
      }
    });
  }, [toggleLibraryPanel, handleSaveBundle, openFindBar, activeDoc]);

  // Listen for .greader / .pdf files double-clicked in macOS Finder
  useEffect(() => {
    const bridge = (window as unknown as { electronAPI?: ElectronBridge }).electronAPI;
    if (!bridge?.onDocumentImported) return;
    return bridge.onDocumentImported((imported) => {
      refreshDocuments();
      openDocument(imported.id);
      showToast(`Restored "${imported.title}" with annotations & chat.`);
    });
  }, [refreshDocuments, openDocument, showToast]);

  // Close Appearance or Budget popover when clicking anywhere outside it
  useEffect(() => {
    if (!showAppearance && !showBudget) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (showAppearance && appearanceRef.current && !appearanceRef.current.contains(e.target as Node)) {
        setShowAppearance(false);
      }
      if (showBudget && budgetRef.current && !budgetRef.current.contains(e.target as Node)) {
        setShowBudget(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick, true);
    return () => document.removeEventListener('mousedown', handleOutsideClick, true);
  }, [showAppearance, showBudget]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        if (activeDoc) {
          e.preventDefault();
          openFindBar();
        }
        return;
      }

      if (e.key === 'Escape') {
        if (showSettings) {
          setShowSettings(false);
        } else if (findOpen) {
          closeFindBar();
        } else if (activeTool !== 'select') {
          setActiveTool('select');
        } else if (selection) {
          setSelection(null);
        } else if (showBudget) {
          setShowBudget(false);
        } else if (showAppearance) {
          setShowAppearance(false);
        } else if (settings.immersiveMode) {
          updateSettings({ ...settings, immersiveMode: false });
        }
        return;
      }

      if (inInput) return;

      if (e.key.toLowerCase() === 's' && activeDoc?.type === 'pdf') {
        e.preventDefault();
        setActiveTool((prev) => (prev === 'snip' ? 'select' : 'snip'));
      } else if (e.key.toLowerCase() === 'h' && activeDoc?.type === 'pdf') {
        e.preventDefault();
        setActiveTool((prev) => (prev === 'highlight' ? 'select' : 'highlight'));
      } else if (e.key.toLowerCase() === 'u' && activeDoc?.type === 'pdf') {
        e.preventDefault();
        setActiveTool((prev) => (prev === 'underline' ? 'select' : 'underline'));
      } else if (e.key.toLowerCase() === 'i' && activeDoc) {
        e.preventDefault();
        updateSettings({ ...settings, immersiveMode: !settings.immersiveMode });
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeTool, selection, showSettings, showBudget, showAppearance, settings, activeDoc, updateSettings, findOpen, openFindBar, closeFindBar]);

  const toggleImmersive = () => {
    const nextImmersive = !settings.immersiveMode;
    updateSettings({ ...settings, immersiveMode: nextImmersive });
    if (nextImmersive) {
      setShowChat(false);
    }
  };

  const firstLocalModel = models.find((m) => m.provider === 'llama');
  const spentEur = usage?.monthEstimatedCostEur ?? 0;
  const limitEur = usage?.budgetLimitEur ?? appSettings.budgetLimitEur;
  const budgetPct = limitEur > 0 ? (spentEur / limitEur) * 100 : 0;

  return (
    <div
      data-reader-theme={settings.theme}
      className="flex h-screen w-screen flex-col overflow-hidden transition-colors duration-200"
      style={{ background: 'var(--bg-app)', color: 'var(--text-primary)' }}
      onMouseDown={() => {
        if (selection) setSelection(null);
      }}
    >
      {/* Top Bar */}
      <header
        onMouseDown={(e) => {
          if (!isMacDesktop || e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, select, a, textarea, [role="button"]')) return;
          const bridge = (window as unknown as { electronAPI?: ElectronBridge }).electronAPI;
          bridge?.startWindowDrag?.();
        }}
        className={`relative z-30 flex items-center justify-between gap-3 border-b pr-3 select-none transition-all ${
          isMacDesktop ? 'app-drag-region pl-[78px]' : 'pl-3'
        } ${settings.immersiveMode ? 'h-11 opacity-85 hover:opacity-100' : 'h-12'}`}
        style={{
          background: 'var(--bg-elevated)',
          borderColor: 'var(--border-color)',
        }}
      >
        {/* Left: Library Toggle & Title */}
        <div className="flex items-center gap-2 min-w-0">
          {!settings.immersiveMode && (
            <button
              type="button"
              onClick={toggleLibraryPanel}
              className="rounded-lg p-1.5 transition-colors hover:opacity-80 cursor-pointer"
              style={{
                background: showLibrary ? 'var(--accent-soft)' : 'transparent',
                color: showLibrary ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              title={showLibrary ? 'Hide Left Panel (⌘\\)' : 'Show Left Panel (⌘\\)'}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className="flex h-6 w-6 items-center justify-center rounded-lg text-white"
              style={{ background: 'var(--accent)' }}
            >
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <span className="text-sm font-semibold tracking-tight hidden sm:inline">
              Gemini Reader
            </span>
          </div>

          {activeDoc && (
            <>
              <span className="text-xs opacity-35">/</span>
              <span
                className="truncate text-xs font-medium max-w-[160px] md:max-w-[260px]"
                style={{ color: 'var(--text-secondary)' }}
                title={activeDoc.title}
              >
                {activeDoc.title}
              </span>
              <button
                type="button"
                onClick={handleCloseViewer}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors hover:opacity-80 cursor-pointer shrink-0"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                title="Close viewer"
              >
                <X className="h-3.5 w-3.5" />
                <span className="hidden md:inline">Close</span>
              </button>
            </>
          )}
        </div>

        {/* Center: PDF Controls when viewing a PDF */}
        {activeDoc?.type === 'pdf' && inlineLinkStack.length === 0 && (
          <div className="hidden md:flex items-center gap-1.5">
            <div
              className="flex items-center gap-1 rounded-lg border px-2 py-1 text-xs"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
            >
              <span style={{ color: 'var(--text-secondary)' }}>Page</span>
              <input
                type="number"
                min={1}
                max={pdfPageCount || 1}
                value={pdfCurrentPage}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (val >= 1 && (!pdfPageCount || val <= pdfPageCount)) {
                    setPdfCurrentPage(val);
                    handleJumpToPage(val);
                  }
                }}
                className="w-11 bg-transparent text-center font-medium outline-none"
              />
              {pdfPageCount && (
                <span style={{ color: 'var(--text-muted)' }}>/ {pdfPageCount}</span>
              )}
            </div>

            <div
              className="flex items-center rounded-lg border"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
            >
              <button
                type="button"
                onClick={() => setPdfZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))}
                className="p-1.5 hover:opacity-70 cursor-pointer"
                title="Zoom Out (⌘- or trackpad pinch)"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setPdfZoom(1.0)}
                className="px-1.5 text-[11px] font-medium hover:opacity-70 cursor-pointer"
                title="Reset zoom to 100% (⌘0)"
              >
                {Math.round(pdfZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)))}
                className="p-1.5 hover:opacity-70 cursor-pointer"
                title="Zoom In (⌘+ or trackpad pinch)"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setActiveTool((t) => (t === 'snip' ? 'select' : 'snip'))}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
              style={{
                background: activeTool === 'snip' ? 'var(--accent)' : 'var(--bg-surface)',
                borderColor: activeTool === 'snip' ? 'var(--accent)' : 'var(--border-color)',
                color: activeTool === 'snip' ? '#ffffff' : 'var(--text-primary)',
              }}
              title="Drag over any chart, diagram, or formula to ask Gemini or local vision model (Shortcut: S)"
            >
              <Scissors className="h-3.5 w-3.5" />
              {activeTool === 'snip' ? 'Snipping...' : 'Snip Region'}
            </button>
          </div>
        )}

        {/* Right: Spend Pill, Appearance, Immersive Mode, Settings, Chat Toggle */}
        <div className="flex items-center gap-1.5">
          {!apiConfigured && !firstLocalModel && (
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-600 cursor-pointer hover:bg-amber-500/25"
            >
              <KeyRound className="h-3 w-3" />
              Setup Models
            </button>
          )}

          {/* Monthly EUR Spend Badge + Dedicated Cost-Only Popover */}
          <div ref={budgetRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setShowBudget((v) => !v);
                setShowAppearance(false);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-opacity hover:opacity-80 cursor-pointer ${
                usage?.budgetExceeded
                  ? 'bg-red-500/15 text-red-600'
                  : budgetPct >= 80
                    ? 'bg-amber-500/15 text-amber-600'
                    : ''
              }`}
              style={
                !usage?.budgetExceeded && budgetPct < 80
                  ? {
                      background: showBudget ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      color: showBudget ? 'var(--accent)' : 'var(--text-secondary)',
                    }
                  : undefined
              }
              title="Monthly Gemini API spend & alert limit"
            >
              {usage?.budgetExceeded && <AlertTriangle className="h-3 w-3" />}
              €{spentEur.toFixed(2)} / €{limitEur.toFixed(0)}
            </button>

            {showBudget && (
              <div className="absolute right-0 top-10 z-50">
                <BudgetPopover
                  usage={usage}
                  appSettings={appSettings}
                  onLimitSaved={refreshConfigAndModels}
                />
              </div>
            )}
          </div>

          {/* Appearance Popover Anchor */}
          <div ref={appearanceRef} className="relative">
            <button
              type="button"
              onClick={() => setShowAppearance((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
              style={{
                background: showAppearance ? 'var(--accent-soft)' : 'transparent',
                color: showAppearance ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              title="Reading Appearance & Themes"
            >
              <Type className="h-4 w-4" />
              <span className="hidden sm:inline">Aa</span>
            </button>

            {showAppearance && (
              <div className="absolute right-0 top-10 z-50">
                <ImmersiveControls
                  settings={settings}
                  onChange={updateSettings}
                  isPdf={activeDoc?.type === 'pdf'}
                />
              </div>
            )}
          </div>

          {activeDoc && (
            <button
              type="button"
              onClick={() => (findOpen ? closeFindBar() : openFindBar())}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
              style={{
                background: findOpen ? 'var(--accent-soft)' : 'transparent',
                color: findOpen ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              title="Find in document (⌘F)"
              aria-label="Find in document"
            >
              <Search className="h-4 w-4" />
            </button>
          )}

          {activeDoc && (
            <button
              type="button"
              onClick={handleListenCurrentPage}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
              style={{
                background: tts.state.status !== 'idle' ? 'var(--accent-soft)' : 'transparent',
                color: tts.state.status !== 'idle' ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              title={
                activeDoc.type === 'pdf' && inlineLinkStack.length === 0
                  ? `Listen to Page ${pdfCurrentPage} (Kokoro-82M ${tts.state.voice})`
                  : `Listen to document (Kokoro-82M ${tts.state.voice})`
              }
            >
              {tts.state.status === 'synthesizing' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
              <span className="hidden xl:inline">
                {tts.state.status === 'playing' ? 'Listening' : 'Listen'}
              </span>
            </button>
          )}

          {activeDoc && (
            <button
              type="button"
              onClick={handleSaveBundle}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Save Portable Bundle (.greader) with document, annotations & chat (⌘S)"
            >
              <Download className="h-4 w-4" />
              <span className="hidden xl:inline">Save</span>
            </button>
          )}

          {activeDoc && (
            <button
              type="button"
              onClick={toggleImmersive}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer"
              style={{
                background: settings.immersiveMode ? 'var(--accent)' : 'var(--bg-subtle)',
                color: settings.immersiveMode ? '#ffffff' : 'var(--text-primary)',
              }}
              title="Toggle Immersive Reading Mode (Shortcut: I)"
            >
              {settings.immersiveMode ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Exit Focus</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Immersive</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="rounded-lg p-1.5 transition-colors hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Settings — API Key, llama.cpp & €3 Budget (⌘,)"
          >
            <Settings className="h-4 w-4" />
          </button>

          {activeDoc && (
            <button
              type="button"
              onClick={() => setShowChat((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg p-1.5 transition-colors hover:opacity-80 cursor-pointer"
              style={{
                background: showChat ? 'var(--accent-soft)' : 'transparent',
                color: showChat ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              title="Toggle Chat Panel"
            >
              {settings.immersiveMode ? (
                <MessageSquare className="h-4 w-4" />
              ) : (
                <PanelRight className="h-4 w-4" />
              )}
            </button>
          )}
        </div>
      </header>

      {/* Budget Exceeded Alert Banner */}
      {usage?.budgetExceeded && !budgetBannerDismissed && (
        <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-700 dark:text-red-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>
              <strong>Budget alert:</strong> Estimated Gemini API spend this month is{' '}
              <strong>€{spentEur.toFixed(2)}</strong>, exceeding your{' '}
              <strong>€{limitEur.toFixed(2)}</strong> limit.
            </span>
          </div>
          <div className="flex items-center gap-2">
            {firstLocalModel && !selectedModel.startsWith('llama::') && (
              <button
                type="button"
                onClick={() => {
                  setSelectedModel(firstLocalModel.id);
                  showToast(`Switched to local model: ${firstLocalModel.displayName}`);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Cpu className="h-3 w-3" />
                Switch to Local Model
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowBudget(true)}
              className="rounded-lg border border-red-500/40 px-2.5 py-1 text-[11px] font-medium hover:bg-red-500/10 cursor-pointer"
            >
              View Budget
            </button>
            <button
              type="button"
              onClick={() => setBudgetBannerDismissed(true)}
              className="rounded p-1 hover:bg-red-500/15 cursor-pointer"
              aria-label="Dismiss alert"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace with Resizable Panes */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Left Sidebar: Library (collapsible + resizable) */}
        {showLibrary && !settings.immersiveMode && (
          <>
            <div
              className="shrink-0 h-full overflow-hidden"
              style={{ width: `${libraryWidth}px` }}
            >
              <LibrarySidebar
                documents={documents}
                activeId={activeDoc?.id || null}
                onSelect={openDocument}
                onUploadFile={handleUploadFile}
                onImportUrl={handleImportUrl}
                onDelete={handleDeleteDocument}
                onHide={toggleLibraryPanel}
                importing={importing}
              />
            </div>

            {/* Left Resizer Handle */}
            <div
              onMouseDown={startLeftResize}
              className="group relative z-20 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center transition-colors"
              style={{
                background: activeResizer === 'left' ? 'var(--accent)' : 'transparent',
              }}
              title="Drag to resize left panel"
            >
              <div
                className="h-full w-px transition-colors group-hover:w-1"
                style={{
                  background: activeResizer === 'left' ? 'var(--accent)' : 'var(--border-color)',
                }}
              />
            </div>
          </>
        )}

        {/* Center Pane: Reader Surface or Welcome Screen */}
        <main className="relative flex-1 min-w-[260px] overflow-hidden h-full">
          {loadingDoc ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
              <Loader2 className="h-4 w-4 animate-spin" />
              Opening document...
            </div>
          ) : activeDoc ? (
            inlineLinkStack.length > 0 ? (
              (() => {
                const currentLink = inlineLinkStack[inlineLinkStack.length - 1];
                const inlineDocRecord: DocumentRecord = {
                  id: currentLink.id,
                  title: currentLink.title,
                  type: 'webpage',
                  source_url: currentLink.source_url,
                  file_path: null,
                  mime_type: 'text/html',
                  file_size: currentLink.content_html.length,
                  page_count: null,
                  content_html: currentLink.content_html,
                  content_text: currentLink.content_text,
                  byline: currentLink.byline,
                  site_name: currentLink.site_name,
                  excerpt: currentLink.excerpt,
                  gemini_file_uri: null,
                  gemini_file_name: null,
                  gemini_file_uploaded_at: null,
                  created_at: Date.now(),
                  updated_at: Date.now(),
                };
                return (
                  <div className="relative flex h-full w-full flex-col">
                    {/* Slim In-Place Link Navigation Bar */}
                    <div
                      className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs shrink-0"
                      style={{
                        background: 'var(--bg-elevated)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={handleInlineBack}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition-opacity hover:opacity-80 cursor-pointer shrink-0"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          {inlineLinkStack.length === 1 ? 'Back to Original' : 'Back'}
                        </button>

                        {inlineLinkStack.length > 1 && (
                          <button
                            type="button"
                            onClick={handleReturnToOriginal}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition-opacity hover:opacity-80 cursor-pointer shrink-0"
                            style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                          >
                            Return to Original
                          </button>
                        )}

                        <span
                          className="truncate text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                          title={currentLink.source_url}
                        >
                          Viewing linked page{currentLink.site_name ? ` · ${currentLink.site_name}` : ''}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleImportUrl(currentLink.source_url)}
                          disabled={importing}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-opacity hover:opacity-85 cursor-pointer"
                          style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                          title="Save this linked page permanently into your Library"
                        >
                          <BookmarkPlus className="h-3.5 w-3.5" />
                          Save to Library
                        </button>
                        <a
                          href={currentLink.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg p-1.5 transition-opacity hover:opacity-75"
                          style={{ color: 'var(--text-muted)' }}
                          title="Open in external browser"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>

                    <div className="relative flex-1 overflow-hidden">
                      {loadingInlineLink && (
                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/15 backdrop-blur-[1px]">
                          <div
                            className="flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium shadow-lg"
                            style={{
                              background: 'var(--bg-elevated)',
                              borderColor: 'var(--border-color)',
                            }}
                          >
                            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
                            Loading linked page...
                          </div>
                        </div>
                      )}
                      <ArticleViewer
                        key={inlineDocRecord.id}
                        doc={inlineDocRecord}
                        settings={settings}
                        annotations={EMPTY_ANNOTATIONS}
                        onFontSizeChange={(nextSize) =>
                          updateSettings({ ...settings, fontSize: nextSize })
                        }
                        onOpenLinkInApp={handleOpenLinkInApp}
                        onTextSelect={setSelection}
                        onImageAsk={handleArticleImageAsk}
                        searchQuery={findOpen ? findQuery : ''}
                        searchCaseSensitive={findCaseSensitive}
                        searchMatchIndex={findIndex}
                        onSearchResultsChange={handleArticleSearchResults}
                      />
                    </div>
                  </div>
                );
              })()
            ) : activeDoc.type === 'pdf' ? (
              <div className="relative h-full w-full">
                <PdfViewer
                  documentId={activeDoc.id}
                  hasCachedText={Boolean(activeDoc.has_cached_text || activeDoc.content_text)}
                  needsLocalTextExtraction={selectedModel.startsWith('llama::')}
                  zoom={pdfZoom}
                  onZoomChange={setPdfZoom}
                  activeTool={activeTool}
                  activeColor={activeColor}
                  annotations={annotations}
                  targetPage={targetPage}
                  onPageCount={setPdfPageCount}
                  onCurrentPageChange={setPdfCurrentPage}
                  extractPageTextRef={pdfExtractPageTextRef}
                  onSnipCapture={handleSnipCapture}
                  onCreateAnnotation={handleCreateAnnotation}
                  onDeleteAnnotation={handleDeleteAnnotation}
                  onTextSelect={setSelection}
                  searchQuery={findOpen ? findQuery : ''}
                  searchCaseSensitive={findCaseSensitive}
                  searchMatchIndex={findIndex}
                  onSearchResultsChange={handlePdfSearchResults}
                />

                {/* Floating Bottom Annotation Dock for PDFs */}
                <div
                  className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 flex items-center gap-1 rounded-full border px-2 py-1.5 shadow-xl backdrop-blur-md"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {(
                    [
                      { id: 'select', icon: MousePointer2, label: 'Select text (Esc)' },
                      { id: 'highlight', icon: Highlighter, label: 'Highlight text (H)' },
                      { id: 'underline', icon: Underline, label: 'Underline text (U)' },
                      { id: 'rect', icon: Square, label: 'Draw rectangle' },
                      { id: 'ellipse', icon: Circle, label: 'Draw circle / ellipse' },
                      { id: 'arrow', icon: ArrowUpRight, label: 'Draw arrow' },
                    ] as const
                  ).map((tool) => {
                    const Icon = tool.icon;
                    const active = activeTool === tool.id;
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={() => setActiveTool(active && tool.id !== 'select' ? 'select' : tool.id)}
                        className="rounded-full p-1.5 transition-colors cursor-pointer hover:opacity-85"
                        style={{
                          background: active
                            ? tool.id === 'select'
                              ? 'var(--accent-soft)'
                              : ANNOTATION_COLORS[activeColor].fill
                            : 'transparent',
                          color: active
                            ? tool.id === 'select'
                              ? 'var(--accent)'
                              : ANNOTATION_COLORS[activeColor].stroke
                            : 'var(--text-secondary)',
                        }}
                        title={tool.label}
                      >
                        <Icon className="h-4 w-4" />
                      </button>
                    );
                  })}

                  <div className="mx-1 h-4 w-px" style={{ background: 'var(--border-color)' }} />

                  {/* Annotation Color Swatches */}
                  <div className="flex items-center gap-1.5 px-1">
                    {(Object.keys(ANNOTATION_COLORS) as AnnotationColor[]).map((col) => (
                      <button
                        key={col}
                        type="button"
                        onClick={() => setActiveColor(col)}
                        className="h-4 w-4 rounded-full transition-transform hover:scale-110 cursor-pointer"
                        style={{
                          backgroundColor: ANNOTATION_COLORS[col].dot,
                          outline: activeColor === col ? '2px solid var(--text-primary)' : 'none',
                          outlineOffset: '1.5px',
                        }}
                        title={`Annotation color: ${ANNOTATION_COLORS[col].label}`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="relative h-full w-full">
                {loadingInlineLink && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/15 backdrop-blur-[1px]">
                    <div
                      className="flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium shadow-lg"
                      style={{
                        background: 'var(--bg-elevated)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
                      Loading linked page...
                    </div>
                  </div>
                )}
                <ArticleViewer
                  key={activeDoc.id}
                  doc={activeDoc}
                  settings={settings}
                  annotations={annotations}
                  initialScrollTop={restoreScrollTop}
                  onScrollPositionChange={(pos) => {
                    originalScrollTopRef.current = pos;
                  }}
                  onFontSizeChange={(nextSize) =>
                    updateSettings({ ...settings, fontSize: nextSize })
                  }
                  onOpenLinkInApp={handleOpenLinkInApp}
                  onTextSelect={setSelection}
                  onImageAsk={handleArticleImageAsk}
                  searchQuery={findOpen ? findQuery : ''}
                  searchCaseSensitive={findCaseSensitive}
                  searchMatchIndex={findIndex}
                  onSearchResultsChange={handleArticleSearchResults}
                />
              </div>
            )
          ) : (
            /* Empty / Welcome Landing Canvas */
            <div
              className="flex h-full items-center justify-center p-6 overflow-y-auto"
              style={{ background: 'var(--bg-surface)' }}
            >
              <div className="w-full max-w-xl space-y-6 text-center">
                <div className="space-y-2">
                  <div
                    className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-white shadow-lg"
                    style={{ background: 'var(--accent)' }}
                  >
                    <BookOpen className="h-6 w-6" />
                  </div>
                  <h1 className="text-2xl font-bold tracking-tight">
                    Read deeply with Gemini or Local Models
                  </h1>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    Open a PDF, Word doc, Markdown note, or public webpage. Chat multimodally with Gemini or your local <code className="text-xs">llama.cpp</code> models—or switch into distraction-free Immersive Reading Mode.
                  </p>
                </div>

                {!apiConfigured && !firstLocalModel && (
                  <div
                    className="flex items-center justify-between gap-3 rounded-xl border p-3.5 text-left text-xs"
                    style={{
                      background: 'var(--bg-elevated)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div>
                      <div className="font-semibold">Connect Gemini or llama.cpp</div>
                      <p className="mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        Add a Gemini API key (with €3.00 spend alert) or point to your local llama.cpp server.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowSettings(true)}
                      className="shrink-0 rounded-lg px-3 py-1.5 font-medium text-white cursor-pointer"
                      style={{ background: 'var(--accent)' }}
                    >
                      Open Settings
                    </button>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => welcomeFileRef.current?.click()}
                    disabled={importing}
                    className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed p-6 transition-all hover:opacity-85 cursor-pointer"
                    style={{
                      background: 'var(--bg-elevated)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    {importing ? (
                      <Loader2 className="h-6 w-6 animate-spin" style={{ color: 'var(--accent)' }} />
                    ) : (
                      <Upload className="h-6 w-6" style={{ color: 'var(--accent)' }} />
                    )}
                    <div className="text-sm font-semibold">Open a Document or Bundle</div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      PDF, DOCX, Markdown, TXT, or .greader
                    </div>
                  </button>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (welcomeUrl.trim()) {
                        handleImportUrl(welcomeUrl.trim());
                        setWelcomeUrl('');
                      }
                    }}
                    className="flex flex-col justify-between gap-3 rounded-2xl border p-5 text-left"
                    style={{
                      background: 'var(--bg-elevated)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <Globe className="h-5 w-5" style={{ color: 'var(--accent)' }} />
                      <div className="text-sm font-semibold">Read a Webpage</div>
                    </div>
                    <div
                      className="flex items-center gap-1.5 rounded-xl border px-2.5 py-2"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                    >
                      <Link2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      <input
                        type="url"
                        value={welcomeUrl}
                        onChange={(e) => setWelcomeUrl(e.target.value)}
                        placeholder="https://example.com/article"
                        className="w-full bg-transparent text-xs outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={importing || !welcomeUrl.trim()}
                      className="w-full rounded-xl py-2 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                      style={{ background: 'var(--accent)' }}
                    >
                      Import & Read
                    </button>
                  </form>
                </div>
              </div>
            </div>
          )}

          {/* Floating Find-in-Document Bar (Cmd+F) */}
          {activeDoc && (
            <FindBar
              open={findOpen}
              query={findQuery}
              caseSensitive={findCaseSensitive}
              totalMatches={findTotal}
              currentIndex={findIndex}
              searching={findSearching}
              focusSeq={findFocusSeq}
              onQueryChange={handleFindQueryChange}
              onToggleCaseSensitive={() => {
                setFindCaseSensitive((v) => !v);
                setFindIndex(0);
              }}
              onPrev={handleFindPrev}
              onNext={handleFindNext}
              onClose={closeFindBar}
            />
          )}

          {/* Floating Read Aloud Player Bar */}
          <TtsPlayerBar
            state={tts.state}
            liftForPdfDock={Boolean(activeDoc?.type === 'pdf' && inlineLinkStack.length === 0)}
            onTogglePlayPause={tts.togglePlayPause}
            onPrev={tts.skipPrev}
            onNext={tts.skipNext}
            onStop={tts.stop}
            onEngineChange={tts.setEngine}
            onVoiceChange={tts.setVoice}
            onSpeedChange={tts.setSpeed}
          />
        </main>

        {/* Right Panel: Chat Companion (resizable split pane or resizable slide-over drawer) */}
        {activeDoc && showChat && (
          <div
            className={
              settings.immersiveMode
                ? 'absolute right-0 top-0 bottom-0 z-40 flex shadow-2xl'
                : 'flex shrink-0 h-full'
            }
            style={{ width: `${chatWidth}px`, maxWidth: '82vw' }}
          >
            {/* Right Resizer Handle */}
            <div
              onMouseDown={startRightResize}
              className="group relative z-20 flex w-2 shrink-0 cursor-col-resize items-center justify-center transition-colors"
              style={{
                background: activeResizer === 'right' ? 'var(--accent-soft)' : 'var(--bg-app)',
                borderLeft: '1px solid var(--border-color)',
                borderRight: '1px solid var(--border-color)',
              }}
              title="Drag to resize reader and chat width"
            >
              <div
                className="h-10 w-1 rounded-full opacity-40 transition-opacity group-hover:opacity-90"
                style={{
                  background: activeResizer === 'right' ? 'var(--accent)' : 'var(--text-muted)',
                }}
              />
            </div>

            <div className="flex-1 min-w-0 h-full">
              <ChatPanel
                key={activeDoc.id}
                doc={activeDoc}
                messages={messages}
                annotations={annotations}
                models={models}
                selectedModel={selectedModel}
                onSelectModel={setSelectedModel}
                onRefreshModels={refreshConfigAndModels}
                pendingQuote={pendingQuote}
                onClearPendingQuote={() => setPendingQuote(null)}
                pendingAttachments={pendingAttachments}
                onAddAttachment={(att) => setPendingAttachments((prev) => [...prev, att])}
                onRemoveAttachment={(idx) =>
                  setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                }
                onClearAttachments={() => setPendingAttachments([])}
                draftPrompt={draftPrompt}
                onDraftPromptChange={setDraftPrompt}
                onMessagesChange={setMessages}
                onDeleteAnnotation={handleDeleteAnnotation}
                onJumpToPage={handleJumpToPage}
                onOpenLinkInApp={handleOpenLinkInApp}
                onToggleSnipMode={
                  activeDoc.type === 'pdf'
                    ? () => setActiveTool((t) => (t === 'snip' ? 'select' : 'snip'))
                    : undefined
                }
                onUsageUpdate={refreshUsageOnly}
                onOpenSettings={() => setShowSettings(true)}
                apiConfigured={apiConfigured}
                activeTtsSourceId={tts.state.activeSourceId}
                ttsStatus={tts.state.status}
                onSpeakMessage={(msgId, content) => {
                  const ok = tts.speak(content, 'AI Response', `msg:${msgId}`);
                  if (!ok) showToast('No readable text found in this response.', 'warning');
                }}
                onToggleTtsPlayPause={tts.togglePlayPause}
              />
            </div>
          </div>
        )}
      </div>

      {/* Selection Floating Action Pill + Inline AI Popover */}
      {activeDoc && selection && (
        <SelectionPopover
          documentId={activeDoc.id}
          model={selectedModel}
          overrideContext={
            inlineLinkStack.length > 0
              ? {
                  title: inlineLinkStack[inlineLinkStack.length - 1].title,
                  text: inlineLinkStack[inlineLinkStack.length - 1].content_text,
                }
              : null
          }
          activeColor={activeColor}
          onSelectColor={setActiveColor}
          selection={selection}
          onClose={() => setSelection(null)}
          onAskInChat={handleAskInChat}
          onSpeak={handleSpeakSelection}
          onSaveAnnotation={handleCreateAnnotation}
          onUsageUpdate={refreshUsageOnly}
        />
      )}

      {/* Hidden global file input so macOS File -> Open (Cmd+O) works anytime */}
      <input
        ref={welcomeFileRef}
        type="file"
        accept=".pdf,.docx,.md,.markdown,.txt,.greader"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleUploadFile(f);
          e.target.value = '';
        }}
      />

      {/* Settings Modal */}
      <SettingsModal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        configured={apiConfigured}
        maskedKey={maskedKey}
        appSettings={appSettings}
        llamaStatus={llamaStatus}
        onConfigSaved={refreshConfigAndModels}
        ttsState={tts.state}
        onTtsEngineChange={tts.setEngine}
        onTtsVoiceChange={tts.setVoice}
        onTtsSpeedChange={tts.setSpeed}
        onTtsKokoroUrlChange={tts.setKokoroUrl}
        onTtsTestVoice={() =>
          tts.speak(
            'Hello! Gemini Reader is now reading aloud with zero extra memory overhead.',
            'Voice Preview'
          )
        }
      />

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-2 text-xs font-medium text-white shadow-xl ${
            toast.type === 'error'
              ? 'bg-red-600'
              : toast.type === 'warning'
                ? 'bg-amber-600'
                : 'bg-zinc-900'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
