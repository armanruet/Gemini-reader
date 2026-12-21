'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type TtsEngine = 'macos' | 'kokoro';

export interface TtsVoiceOption {
  id: string;
  label: string;
  meta: string;
}

export const KOKORO_VOICES: TtsVoiceOption[] = [
  { id: 'af_heart', label: 'Heart (Default)', meta: 'US · F' },
  { id: 'af_bella', label: 'Bella', meta: 'US · F' },
  { id: 'af_nicole', label: 'Nicole', meta: 'US · F' },
  { id: 'af_sarah', label: 'Sarah', meta: 'US · F' },
  { id: 'af_sky', label: 'Sky', meta: 'US · F' },
  { id: 'am_michael', label: 'Michael', meta: 'US · M' },
  { id: 'am_adam', label: 'Adam', meta: 'US · M' },
  { id: 'am_fenrir', label: 'Fenrir', meta: 'US · M' },
  { id: 'bf_emma', label: 'Emma', meta: 'UK · F' },
  { id: 'bf_alice', label: 'Alice', meta: 'UK · F' },
  { id: 'bm_george', label: 'George', meta: 'UK · M' },
  { id: 'bm_daniel', label: 'Daniel', meta: 'UK · M' },
];

export const TTS_SPEEDS = [0.8, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];

const TTS_PREFS_KEY = 'gemini-reader-tts-prefs-v2';

export interface TtsPrefs {
  engine: TtsEngine;
  macosVoice: string;
  kokoroVoice: string;
  kokoroUrl: string;
  speed: number;
}

const DEFAULT_PREFS: TtsPrefs = {
  engine: 'macos',
  macosVoice: '',
  kokoroVoice: 'af_heart',
  kokoroUrl: 'http://127.0.0.1:8880',
  speed: 1.0,
};

export function loadTtsPrefs(): TtsPrefs {
  try {
    const raw = localStorage.getItem(TTS_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TtsPrefs>;
      return {
        engine: parsed.engine === 'kokoro' ? 'kokoro' : 'macos',
        macosVoice: typeof parsed.macosVoice === 'string' ? parsed.macosVoice : '',
        kokoroVoice: typeof parsed.kokoroVoice === 'string' && parsed.kokoroVoice ? parsed.kokoroVoice : 'af_heart',
        kokoroUrl: typeof parsed.kokoroUrl === 'string' && parsed.kokoroUrl ? parsed.kokoroUrl : 'http://127.0.0.1:8880',
        speed: typeof parsed.speed === 'number' && parsed.speed >= 0.5 && parsed.speed <= 2.5 ? parsed.speed : 1.0,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_PREFS };
}

export function saveTtsPrefs(prefs: TtsPrefs) {
  try {
    localStorage.setItem(TTS_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function splitTextForTts(rawText: string): string[] {
  const cleaned = rawText
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[p\.\s*(\d+(?:\s*[-–,]\s*\d+)*)\]/gi, '')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' ')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_`~>|]/g, ' ')
    .replace(/-\s*\n\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  const rawSentences = cleaned.match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [cleaned];
  const chunks: string[] = [];
  let buffer = '';

  const pushLongSentence = (sentence: string) => {
    const MAX_LEN = 260;
    if (sentence.length <= MAX_LEN) {
      chunks.push(sentence);
      return;
    }
    const clauses = sentence.split(/(?<=[,;:\u2014])\s+/);
    let sub = '';
    for (const clause of clauses) {
      if ((sub + ' ' + clause).trim().length <= MAX_LEN) {
        sub = (sub + ' ' + clause).trim();
      } else {
        if (sub) chunks.push(sub);
        if (clause.length <= MAX_LEN) {
          sub = clause;
        } else {
          const words = clause.split(/\s+/);
          let line = '';
          for (const w of words) {
            if ((line + ' ' + w).trim().length > MAX_LEN) {
              if (line) chunks.push(line);
              line = w;
            } else {
              line = (line + ' ' + w).trim();
            }
          }
          sub = line;
        }
      }
    }
    if (sub) chunks.push(sub);
  };

  for (const raw of rawSentences) {
    const s = raw.trim();
    if (!s) continue;
    if (buffer && (buffer + ' ' + s).length <= 220) {
      buffer = `${buffer} ${s}`;
    } else {
      if (buffer) pushLongSentence(buffer);
      buffer = s;
    }
  }
  if (buffer) pushLongSentence(buffer);

  return chunks;
}

export type TtsPlaybackStatus = 'idle' | 'synthesizing' | 'playing' | 'paused' | 'error';

export interface TtsState {
  status: TtsPlaybackStatus;
  activeSourceId: string | null;
  sourceLabel: string;
  sentences: string[];
  currentIndex: number;
  engine: TtsEngine;
  voice: string;
  macosVoice: string;
  kokoroVoice: string;
  kokoroUrl: string;
  kokoroConnected: boolean;
  macosVoices: TtsVoiceOption[];
  speed: number;
  error: string | null;
}

export function useKokoroTts() {
  const [state, setState] = useState<TtsState>({
    status: 'idle',
    activeSourceId: null,
    sourceLabel: '',
    sentences: [],
    currentIndex: 0,
    engine: 'macos',
    voice: 'Samantha',
    macosVoice: 'Samantha',
    kokoroVoice: 'af_heart',
    kokoroUrl: 'http://127.0.0.1:8880',
    kokoroConnected: false,
    macosVoices: [{ id: 'Samantha', label: 'Samantha', meta: 'en_US' }],
    speed: 1.0,
    error: null,
  });

  const prefsRef = useRef<TtsPrefs>({ ...DEFAULT_PREFS });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const prefetchCacheRef = useRef<Map<string, Promise<Blob>>>(new Map());
  const sessionIdRef = useRef(0);
  const sentencesRef = useRef<string[]>([]);
  const currentIndexRef = useRef(0);
  const kokoroProbeTimerRef = useRef<number | null>(null);

  const refreshVoices = useCallback(async (overrideKokoroUrl?: string) => {
    const kUrl = (overrideKokoroUrl ?? prefsRef.current.kokoroUrl).trim();
    try {
      const res = await fetch(`/api/tts/voices?kokoroUrl=${encodeURIComponent(kUrl)}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        macosVoices?: Array<{ id: string; label: string; locale: string; quality: string }>;
        defaultMacosVoice?: string;
        kokoroConnected?: boolean;
      };
      const mapped: TtsVoiceOption[] = (data.macosVoices || []).map((v) => ({
        id: v.id,
        label: v.label,
        meta: v.quality !== 'Standard' ? `${v.locale} · ${v.quality}` : v.locale,
      }));
      const defaultMac = data.defaultMacosVoice || mapped[0]?.id || 'Samantha';
      const chosenMac =
        prefsRef.current.macosVoice && mapped.some((v) => v.id === prefsRef.current.macosVoice)
          ? prefsRef.current.macosVoice
          : defaultMac;

      prefsRef.current = { ...prefsRef.current, macosVoice: chosenMac };
      saveTtsPrefs(prefsRef.current);

      setState((prev) => ({
        ...prev,
        macosVoices: mapped.length > 0 ? mapped : prev.macosVoices,
        macosVoice: chosenMac,
        voice: prefsRef.current.engine === 'kokoro' ? prefsRef.current.kokoroVoice : chosenMac,
        kokoroConnected: Boolean(data.kokoroConnected),
      }));
    } catch {
      // ignore offline probe error
    }
  }, []);

  useEffect(() => {
    const loaded = loadTtsPrefs();
    prefsRef.current = loaded;
    setState((prev) => ({
      ...prev,
      engine: loaded.engine,
      macosVoice: loaded.macosVoice || 'Samantha',
      kokoroVoice: loaded.kokoroVoice,
      kokoroUrl: loaded.kokoroUrl,
      voice: loaded.engine === 'kokoro' ? loaded.kokoroVoice : loaded.macosVoice || 'Samantha',
      speed: loaded.speed,
    }));
    void refreshVoices(loaded.kokoroUrl);
  }, [refreshVoices]);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (activeUrlRef.current) {
      URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
    }
  }, []);

  const fetchSentenceAudio = useCallback((text: string, p: TtsPrefs) => {
    const voice = p.engine === 'kokoro' ? p.kokoroVoice : p.macosVoice || 'Samantha';
    const key = `${p.engine}|${voice}|${p.speed}|${p.kokoroUrl}|${text}`;
    const existing = prefetchCacheRef.current.get(key);
    if (existing) return existing;

    const promise = fetch('/api/tts/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        engine: p.engine,
        voice,
        speed: p.speed,
        kokoroUrl: p.kokoroUrl,
      }),
    }).then(async (res) => {
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `TTS failed (${res.status})`);
      }
      return res.blob();
    });

    if (prefetchCacheRef.current.size >= 2) {
      const oldest = prefetchCacheRef.current.keys().next().value;
      if (oldest) prefetchCacheRef.current.delete(oldest);
    }
    prefetchCacheRef.current.set(key, promise);
    promise.catch(() => prefetchCacheRef.current.delete(key));
    return promise;
  }, []);

  const playFromIndex = useCallback(
    async (index: number, sessionId: number) => {
      const list = sentencesRef.current;
      if (sessionId !== sessionIdRef.current) return;

      if (index < 0 || index >= list.length) {
        stopAudio();
        setState((prev) => ({ ...prev, status: 'idle', activeSourceId: null, currentIndex: 0 }));
        return;
      }

      stopAudio();
      currentIndexRef.current = index;
      const p = prefsRef.current;

      setState((prev) => ({
        ...prev,
        currentIndex: index,
        status: 'synthesizing',
        error: null,
      }));

      try {
        const blob = await fetchSentenceAudio(list[index], p);
        if (sessionId !== sessionIdRef.current) return;

        // Prefetch next sentence for gapless playback
        if (index + 1 < list.length) {
          fetchSentenceAudio(list[index + 1], p).catch(() => {});
        }

        const url = URL.createObjectURL(blob);
        activeUrlRef.current = url;

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        audio.src = url;
        audio.onended = () => {
          if (sessionId !== sessionIdRef.current) return;
          if (activeUrlRef.current === url) {
            URL.revokeObjectURL(url);
            activeUrlRef.current = null;
          }
          if (index + 1 < sentencesRef.current.length) {
            void playFromIndex(index + 1, sessionId);
          } else {
            setState((prev) => ({ ...prev, status: 'idle', activeSourceId: null, currentIndex: 0 }));
          }
        };
        audio.onerror = () => {
          if (sessionId !== sessionIdRef.current) return;
          stopAudio();
          setState((prev) => ({
            ...prev,
            status: 'error',
            error: 'Audio playback failed.',
          }));
        };

        await audio.play();
        if (sessionId !== sessionIdRef.current) return;
        setState((prev) => ({ ...prev, status: 'playing', currentIndex: index, error: null }));
      } catch (err) {
        if (sessionId !== sessionIdRef.current) return;
        stopAudio();
        setState((prev) => ({
          ...prev,
          status: 'error',
          error: err instanceof Error ? err.message : 'TTS synthesis failed.',
        }));
      }
    },
    [fetchSentenceAudio, stopAudio]
  );

  const speak = useCallback(
    (rawText: string, sourceLabel = 'Selection', sourceId: string | null = null) => {
      const chunks = splitTextForTts(rawText);
      if (chunks.length === 0) {
        sessionIdRef.current += 1;
        stopAudio();
        sentencesRef.current = [];
        currentIndexRef.current = 0;
        setState((prev) => ({
          ...prev,
          status: 'error',
          activeSourceId: null,
          sentences: [],
          currentIndex: 0,
          error: 'No readable text found.',
        }));
        return false;
      }
      sessionIdRef.current += 1;
      const sid = sessionIdRef.current;
      sentencesRef.current = chunks;
      currentIndexRef.current = 0;
      prefetchCacheRef.current.clear();

      setState((prev) => ({
        ...prev,
        activeSourceId: sourceId,
        sourceLabel,
        sentences: chunks,
        currentIndex: 0,
        error: null,
      }));

      void playFromIndex(0, sid);
      return true;
    },
    [playFromIndex]
  );

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (state.status === 'playing' && audio) {
      audio.pause();
      setState((prev) => ({ ...prev, status: 'paused' }));
    } else if (state.status === 'paused' && audio) {
      audio.play().catch(() => {});
      setState((prev) => ({ ...prev, status: 'playing' }));
    } else if (sentencesRef.current.length > 0) {
      sessionIdRef.current += 1;
      void playFromIndex(currentIndexRef.current, sessionIdRef.current);
    }
  }, [playFromIndex, state.status]);

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    stopAudio();
    sentencesRef.current = [];
    currentIndexRef.current = 0;
    prefetchCacheRef.current.clear();
    setState((prev) => ({
      ...prev,
      status: 'idle',
      activeSourceId: null,
      sentences: [],
      currentIndex: 0,
      sourceLabel: '',
      error: null,
    }));
  }, [stopAudio]);

  const skipPrev = useCallback(() => {
    if (sentencesRef.current.length === 0) return;
    sessionIdRef.current += 1;
    void playFromIndex(Math.max(0, currentIndexRef.current - 1), sessionIdRef.current);
  }, [playFromIndex]);

  const skipNext = useCallback(() => {
    if (sentencesRef.current.length === 0) return;
    sessionIdRef.current += 1;
    void playFromIndex(
      Math.min(sentencesRef.current.length - 1, currentIndexRef.current + 1),
      sessionIdRef.current
    );
  }, [playFromIndex]);

  const setEngine = useCallback(
    (engine: TtsEngine) => {
      const next = { ...prefsRef.current, engine };
      prefsRef.current = next;
      saveTtsPrefs(next);
      prefetchCacheRef.current.clear();
      const activeVoice = engine === 'kokoro' ? next.kokoroVoice : next.macosVoice || 'Samantha';
      setState((prev) => ({ ...prev, engine, voice: activeVoice, error: null }));
      if (sentencesRef.current.length > 0 && state.status !== 'idle') {
        sessionIdRef.current += 1;
        void playFromIndex(currentIndexRef.current, sessionIdRef.current);
      }
    },
    [playFromIndex, state.status]
  );

  const setVoice = useCallback(
    (voice: string) => {
      const next =
        prefsRef.current.engine === 'kokoro'
          ? { ...prefsRef.current, kokoroVoice: voice }
          : { ...prefsRef.current, macosVoice: voice };
      prefsRef.current = next;
      saveTtsPrefs(next);
      prefetchCacheRef.current.clear();
      setState((prev) => ({
        ...prev,
        voice,
        kokoroVoice: next.kokoroVoice,
        macosVoice: next.macosVoice,
      }));
      if (sentencesRef.current.length > 0 && state.status !== 'idle') {
        sessionIdRef.current += 1;
        void playFromIndex(currentIndexRef.current, sessionIdRef.current);
      }
    },
    [playFromIndex, state.status]
  );

  const setSpeed = useCallback(
    (speed: number) => {
      const next = { ...prefsRef.current, speed };
      prefsRef.current = next;
      saveTtsPrefs(next);
      prefetchCacheRef.current.clear();
      setState((prev) => ({ ...prev, speed }));
      if (sentencesRef.current.length > 0 && state.status !== 'idle') {
        sessionIdRef.current += 1;
        void playFromIndex(currentIndexRef.current, sessionIdRef.current);
      }
    },
    [playFromIndex, state.status]
  );

  const setKokoroUrl = useCallback(
    (kokoroUrl: string) => {
      const next = { ...prefsRef.current, kokoroUrl };
      prefsRef.current = next;
      saveTtsPrefs(next);
      prefetchCacheRef.current.clear();
      setState((prev) => ({ ...prev, kokoroUrl }));
      if (kokoroProbeTimerRef.current !== null) {
        window.clearTimeout(kokoroProbeTimerRef.current);
      }
      kokoroProbeTimerRef.current = window.setTimeout(() => {
        void refreshVoices(kokoroUrl);
      }, 350);
    },
    [refreshVoices]
  );

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      if (kokoroProbeTimerRef.current !== null) {
        window.clearTimeout(kokoroProbeTimerRef.current);
      }
      stopAudio();
    };
  }, [stopAudio]);

  return {
    state,
    speak,
    stop,
    togglePlayPause,
    skipPrev,
    skipNext,
    setEngine,
    setVoice,
    setSpeed,
    setKokoroUrl,
    refreshVoices,
  };
}
