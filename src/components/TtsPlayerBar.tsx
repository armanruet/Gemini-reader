'use client';

import React from 'react';
import {
  AlertCircle,
  Loader2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react';
import { KOKORO_VOICES, TTS_SPEEDS, type TtsEngine, type TtsState } from '@/lib/kokoroTts';

interface TtsPlayerBarProps {
  state: TtsState;
  liftForPdfDock?: boolean;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onEngineChange: (engine: TtsEngine) => void;
  onVoiceChange: (voice: string) => void;
  onSpeedChange: (speed: number) => void;
}

export function TtsPlayerBar({
  state,
  liftForPdfDock = false,
  onTogglePlayPause,
  onPrev,
  onNext,
  onStop,
  onEngineChange,
  onVoiceChange,
  onSpeedChange,
}: TtsPlayerBarProps) {
  if (state.status === 'idle' && !state.error) return null;

  const isLoading = state.status === 'synthesizing';
  const isPlaying = state.status === 'playing';
  const total = state.sentences.length;
  const currentSentence = state.sentences[state.currentIndex] || '';
  const voiceList = state.engine === 'kokoro' ? KOKORO_VOICES : state.macosVoices;

  return (
    <div
      className={`pointer-events-auto absolute ${liftForPdfDock ? 'bottom-[4.25rem]' : 'bottom-4'} left-1/2 z-40 w-[min(680px,calc(100%-2rem))] -translate-x-1/2 rounded-2xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-md`}
      style={{
        background: 'var(--bg-elevated)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <div
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : state.error ? (
            <AlertCircle className="h-4 w-4 text-rose-500" />
          ) : (
            <Volume2 className="h-4 w-4" />
          )}
        </div>

        {/* Source & Sentence Status */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-medium">
            <span className="truncate">{state.sourceLabel || 'Read Aloud'}</span>
            {total > 0 && (
              <span
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-normal"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                {state.currentIndex + 1} / {total}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {state.error ? (
              <span className="text-rose-500">{state.error}</span>
            ) : isLoading ? (
              `Synthesizing (${state.engine === 'kokoro' ? `Kokoro · ${state.voice}` : state.voice})...`
            ) : (
              currentSentence || 'Ready'
            )}
          </div>
        </div>

        {/* Quick Fallback Button if Kokoro isn't running */}
        {state.error && state.engine === 'kokoro' && (
          <button
            type="button"
            onClick={() => onEngineChange('macos')}
            className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-white cursor-pointer hover:opacity-90"
            style={{ background: 'var(--accent)' }}
          >
            Use macOS Voice
          </button>
        )}

        {/* Transport Controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onPrev}
            disabled={total <= 1 || state.currentIndex <= 0}
            className="rounded-lg p-1.5 transition-opacity hover:opacity-75 disabled:opacity-30 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Previous sentence"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onTogglePlayPause}
            disabled={isLoading || Boolean(state.error)}
            className="flex h-8 w-8 items-center justify-center rounded-full text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
            style={{ background: 'var(--accent)' }}
            title={isPlaying ? 'Pause' : 'Play'}
          >
            {isLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
            )}
          </button>

          <button
            type="button"
            onClick={onNext}
            disabled={total <= 1 || state.currentIndex >= total - 1}
            className="rounded-lg p-1.5 transition-opacity hover:opacity-75 disabled:opacity-30 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Next sentence"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Voice & Speed Pickers */}
        <div className="hidden sm:flex items-center gap-1.5 shrink-0">
          <select
            value={state.voice}
            onChange={(e) => onVoiceChange(e.target.value)}
            className="max-w-[140px] rounded-lg border px-2 py-1 text-[11px] font-medium outline-none cursor-pointer"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            title={state.engine === 'kokoro' ? 'Kokoro-82M Voice' : 'Native macOS Voice'}
          >
            {voiceList.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>

          <select
            value={String(state.speed)}
            onChange={(e) => onSpeedChange(parseFloat(e.target.value))}
            className="rounded-lg border px-1.5 py-1 text-[11px] font-medium outline-none cursor-pointer"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            title="Playback speed"
          >
            {TTS_SPEEDS.map((s) => (
              <option key={s} value={String(s)}>
                {s}×
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onStop}
          className="rounded-lg p-1.5 transition-opacity hover:opacity-70 cursor-pointer shrink-0"
          style={{ color: 'var(--text-muted)' }}
          title="Stop listening"
          aria-label="Stop listening"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
