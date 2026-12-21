'use client';

import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  ExternalLink,
  KeyRound,
  Loader2,
  Volume2,
  X,
} from 'lucide-react';
import { KOKORO_VOICES, TTS_SPEEDS, type TtsEngine, type TtsState } from '@/lib/kokoroTts';
import type { AppSettings } from '@/types';

interface LlamaStatus {
  enabled: boolean;
  connected: boolean;
  baseUrl: string;
  count: number;
  error: string | null;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  configured: boolean;
  maskedKey: string | null;
  appSettings: AppSettings;
  llamaStatus: LlamaStatus | null;
  onConfigSaved: () => Promise<void>;
  ttsState: TtsState;
  onTtsEngineChange: (engine: TtsEngine) => void;
  onTtsVoiceChange: (voice: string) => void;
  onTtsSpeedChange: (speed: number) => void;
  onTtsKokoroUrlChange: (url: string) => void;
  onTtsTestVoice: () => void;
}

export function SettingsModal({
  open,
  onClose,
  configured,
  maskedKey,
  appSettings,
  llamaStatus,
  onConfigSaved,
  ttsState,
  onTtsEngineChange,
  onTtsVoiceChange,
  onTtsSpeedChange,
  onTtsKokoroUrlChange,
  onTtsTestVoice,
}: SettingsModalProps) {
  const [apiKey, setApiKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);
  const [keyErr, setKeyErr] = useState<string | null>(null);

  const [llamaEnabled, setLlamaEnabled] = useState(appSettings.llamaEnabled);
  const [llamaBaseUrl, setLlamaBaseUrl] = useState(appSettings.llamaBaseUrl);
  const [llamaApiKey, setLlamaApiKey] = useState(appSettings.llamaApiKey);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);
  const [memStats, setMemStats] = useState<{
    electronMb: number;
    rendererMb: number;
    serverMb: number;
    totalMb: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setLlamaEnabled(appSettings.llamaEnabled);
    setLlamaBaseUrl(appSettings.llamaBaseUrl);
    setLlamaApiKey(appSettings.llamaApiKey);
    setSettingsMsg(null);
    setSettingsErr(null);
    setKeyMsg(null);
    setKeyErr(null);
    // Sync form fields only when the modal opens so saving doesn't wipe confirmation messages
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const bridge = (
      window as unknown as {
        electronAPI?: {
          getMemoryStats?: () => Promise<{
            electronMb: number;
            rendererMb: number;
            serverMb: number;
            totalMb: number;
          }>;
        };
      }
    ).electronAPI;

    const pollMem = () => {
      if (bridge?.getMemoryStats) {
        bridge.getMemoryStats().then(setMemStats).catch(() => {});
      }
    };
    pollMem();
    const timer = window.setInterval(pollMem, 2000);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim()) return;
    setSavingKey(true);
    setKeyErr(null);
    setKeyMsg(null);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save key.');
      setApiKey('');
      setKeyMsg('Gemini API key saved.');
      await onConfigSaved();
    } catch (err) {
      setKeyErr(err instanceof Error ? err.message : 'Failed to save key.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleSaveAppSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsErr(null);
    setSettingsMsg(null);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            llamaEnabled,
            llamaBaseUrl: llamaBaseUrl.trim() || 'http://127.0.0.1:8080',
            llamaApiKey: llamaApiKey.trim(),
            budgetLimitEur: appSettings.budgetLimitEur,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save settings.');
      await onConfigSaved();
      setSettingsMsg('Saved & refreshed local models.');
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border p-4 shadow-2xl space-y-3"
        style={{
          background: 'var(--bg-elevated)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Settings — Models, Local llama.cpp & Voice</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 hover:opacity-70 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. Gemini API Key */}
        <form
          onSubmit={handleSaveKey}
          className="rounded-xl border p-3 space-y-2"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-semibold">
              <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Gemini API Key
              <a
                href="https://aistudio.google.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 inline-flex items-center gap-0.5 font-normal text-[11px] hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                AI Studio <ExternalLink className="h-2.5 w-2.5" />
              </a>
            </span>
            {configured ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Connected ({maskedKey})
              </span>
            ) : (
              <span className="text-[11px] text-amber-500 font-medium">Not configured</span>
            )}
          </div>

          <div className="flex gap-2">
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={configured ? 'Paste new key to replace… (stored locally in .env.local)' : 'AIza…'}
              className="flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
            />
            <button
              type="submit"
              disabled={savingKey || !apiKey.trim()}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer shrink-0"
              style={{ background: 'var(--accent)' }}
            >
              {savingKey && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Key
            </button>
          </div>
          {(keyMsg || keyErr) && (
            <div className="text-[11px]">
              {keyMsg && <span className="text-emerald-600">{keyMsg}</span>}
              {keyErr && <span className="text-red-500">{keyErr}</span>}
            </div>
          )}
        </form>

        {/* 2. Local Models (llama.cpp) — Compact, no API budget limit here */}
        <form
          onSubmit={handleSaveAppSettings}
          className="rounded-xl border p-3 space-y-2.5"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <Cpu className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Local Models (llama.cpp)
              <input
                type="checkbox"
                checked={llamaEnabled}
                onChange={(e) => setLlamaEnabled(e.target.checked)}
                className="ml-1 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
              />
            </label>
            {llamaEnabled ? (
              llamaStatus?.connected ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Connected ({llamaStatus.count} model{llamaStatus.count === 1 ? '' : 's'})
                </span>
              ) : (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Not detected
                </span>
              )
            ) : (
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Disabled
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Server URL
              </label>
              <input
                type="url"
                value={llamaBaseUrl}
                onChange={(e) => setLlamaBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:8080"
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Optional API Key
              </label>
              <input
                type="password"
                value={llamaApiKey}
                onChange={(e) => setLlamaApiKey(e.target.value)}
                placeholder="Blank if none"
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="truncate text-[11px]">
              {settingsMsg ? (
                <span className="text-emerald-600">{settingsMsg}</span>
              ) : settingsErr ? (
                <span className="text-red-500">{settingsErr}</span>
              ) : llamaEnabled && llamaStatus?.error ? (
                <span style={{ color: 'var(--text-muted)' }}>{llamaStatus.error}</span>
              ) : (
                <span style={{ color: 'var(--text-muted)' }}>
                  Tip: <code>llama-server -m model.gguf --port 8080</code>
                </span>
              )}
            </div>
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer shrink-0"
              style={{ background: 'var(--accent)' }}
            >
              {savingSettings && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save & Test
            </button>
          </div>
        </form>

        {/* 3. Read Aloud Voice (Native macOS + Optional Local Kokoro-82M) */}
        <div
          className="rounded-xl border p-3 space-y-2"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-semibold">
              <Volume2 className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Read Aloud (0 MB WebKit RAM)
            </span>
            <div
              className="inline-flex rounded-lg p-0.5 text-[11px]"
              style={{ background: 'var(--bg-subtle)' }}
            >
              <button
                type="button"
                onClick={() => onTtsEngineChange('macos')}
                className="rounded-md px-2 py-0.5 font-medium cursor-pointer transition-colors"
                style={{
                  background: ttsState.engine === 'macos' ? 'var(--bg-elevated)' : 'transparent',
                  color: ttsState.engine === 'macos' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                macOS Native
              </button>
              <button
                type="button"
                onClick={() => onTtsEngineChange('kokoro')}
                className="rounded-md px-2 py-0.5 font-medium cursor-pointer transition-colors"
                style={{
                  background: ttsState.engine === 'kokoro' ? 'var(--bg-elevated)' : 'transparent',
                  color: ttsState.engine === 'kokoro' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                Kokoro-82M
              </button>
            </div>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1 space-y-1 min-w-0">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                {ttsState.engine === 'kokoro' ? 'Kokoro Voice' : 'macOS Voice'}
              </label>
              <select
                value={ttsState.voice}
                onChange={(e) => onTtsVoiceChange(e.target.value)}
                className="w-full rounded-lg border px-2 py-1.5 text-xs outline-none cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              >
                {(ttsState.engine === 'kokoro' ? KOKORO_VOICES : ttsState.macosVoices).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} ({v.meta})
                  </option>
                ))}
              </select>
            </div>

            <div className="w-20 space-y-1 shrink-0">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Speed
              </label>
              <select
                value={String(ttsState.speed)}
                onChange={(e) => onTtsSpeedChange(parseFloat(e.target.value))}
                className="w-full rounded-lg border px-2 py-1.5 text-xs outline-none cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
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
              onClick={onTtsTestVoice}
              className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
              style={{ background: 'var(--accent)' }}
            >
              Test
            </button>
          </div>

          {ttsState.engine === 'kokoro' && (
            <div className="flex items-center gap-2 pt-0.5">
              <input
                type="url"
                value={ttsState.kokoroUrl}
                onChange={(e) => onTtsKokoroUrlChange(e.target.value)}
                placeholder="http://127.0.0.1:8880"
                className="flex-1 rounded-lg border px-2.5 py-1 text-xs outline-none"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              />
              <span
                className={`text-[11px] font-medium shrink-0 ${
                  ttsState.kokoroConnected ? 'text-emerald-600' : 'text-amber-500'
                }`}
              >
                {ttsState.kokoroConnected ? 'Connected' : 'Not running'}
              </span>
            </div>
          )}
        </div>

        {/* 4. Compact Live App Memory Strip */}
        {memStats && (
          <div
            className="flex items-center justify-between rounded-xl border px-3 py-2 text-[11px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
          >
            <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
              <Activity className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Live App Memory
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              Total <strong style={{ color: 'var(--text-primary)' }}>{memStats.totalMb} MB</strong> · WebKit{' '}
              {memStats.rendererMb} MB · Rust Core {memStats.serverMb} MB
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
