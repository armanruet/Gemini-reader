'use client';

import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Coins,
  Cpu,
  ExternalLink,
  KeyRound,
  Loader2,
  Volume2,
  X,
} from 'lucide-react';
import { KOKORO_VOICES, TTS_SPEEDS, type TtsEngine, type TtsState } from '@/lib/kokoroTts';
import type { AppSettings, UsageSummary } from '@/types';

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
  usage: UsageSummary | null;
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
  usage,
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
  const [budgetLimitEur, setBudgetLimitEur] = useState(String(appSettings.budgetLimitEur));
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
    if (open) {
      setLlamaEnabled(appSettings.llamaEnabled);
      setLlamaBaseUrl(appSettings.llamaBaseUrl);
      setLlamaApiKey(appSettings.llamaApiKey);
      setBudgetLimitEur(String(appSettings.budgetLimitEur));
      setSettingsMsg(null);
      setSettingsErr(null);
      setKeyMsg(null);
      setKeyErr(null);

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
    }
  }, [open, appSettings]);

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
      setKeyMsg('Saved Gemini API key locally and refreshed models.');
      await onConfigSaved();
    } catch (err) {
      setKeyErr(err instanceof Error ? err.message : 'Failed to save API key.');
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
      const parsedBudget = Number(budgetLimitEur);
      if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
        throw new Error('Budget limit must be a positive number in euros.');
      }

      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            llamaEnabled,
            llamaBaseUrl: llamaBaseUrl.trim() || 'http://127.0.0.1:8080',
            llamaApiKey: llamaApiKey.trim(),
            budgetLimitEur: parsedBudget,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save settings.');
      await onConfigSaved();
      setSettingsMsg('Saved settings and refreshed local & Gemini models.');
    } catch (err) {
      setSettingsErr(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const spentEur = usage?.monthEstimatedCostEur ?? 0;
  const limitEur = usage?.budgetLimitEur ?? appSettings.budgetLimitEur ?? 3;
  const pct = Math.min(100, limitEur > 0 ? (spentEur / limitEur) * 100 : 0);
  const isExceeded = spentEur >= limitEur;
  const isNear = !isExceeded && pct >= 80;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl border p-5 shadow-2xl space-y-5"
        style={{
          background: 'var(--bg-elevated)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Settings — Models, llama.cpp & Budget</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 hover:opacity-70 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. Monthly Gemini API Budget (€3.00 default) */}
        <div
          className="rounded-xl border p-4 space-y-3"
          style={{
            background: 'var(--bg-surface)',
            borderColor: isExceeded ? 'rgba(239, 68, 68, 0.5)' : 'var(--border-color)',
          }}
        >
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="flex items-center gap-1.5">
              <Coins className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Monthly Gemini API Spend Guardrail
            </span>
            {isExceeded ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-600">
                <AlertTriangle className="h-3 w-3" />
                Over €{limitEur.toFixed(2)} limit
              </span>
            ) : isNear ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-600">
                Approaching limit
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600">
                Within budget
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between">
              <div className="text-xl font-bold">
                €{spentEur.toFixed(3)}
                <span className="ml-1.5 text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
                  / €{limitEur.toFixed(2)} monthly alert limit
                </span>
              </div>
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                {pct.toFixed(1)}%
              </span>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: 'var(--bg-subtle)' }}>
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${pct}%`,
                  background: isExceeded ? '#ef4444' : isNear ? '#f59e0b' : 'var(--accent)',
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-1 text-center">
            <div className="rounded-lg p-2" style={{ background: 'var(--bg-elevated)' }}>
              <div className="text-sm font-semibold">{usage?.monthRequests ?? 0}</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Requests (mo)
              </div>
            </div>
            <div className="rounded-lg p-2" style={{ background: 'var(--bg-elevated)' }}>
              <div className="text-sm font-semibold">
                {(((usage?.totalPromptTokens ?? 0) + (usage?.totalOutputTokens ?? 0)) / 1000).toFixed(1)}k
              </div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Total tokens
              </div>
            </div>
            <div className="rounded-lg p-2" style={{ background: 'var(--bg-elevated)' }}>
              <div className="text-sm font-semibold">${(usage?.monthEstimatedCostUsd ?? 0).toFixed(3)}</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Est. USD (mo)
              </div>
            </div>
          </div>

          <p className="text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Estimated from token counts (local llama.cpp chats cost €0.00). Check exact Google Cloud credit deductions in Google AI Studio Billing.
          </p>
        </div>

        {/* 2. Local Models (llama.cpp) + Budget Limit Form */}
        <form
          onSubmit={handleSaveAppSettings}
          className="rounded-xl border p-4 space-y-3.5"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <Cpu className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Local Models (llama.cpp)
            </span>
            {llamaEnabled ? (
              llamaStatus?.connected ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Connected ({llamaStatus.count} model{llamaStatus.count === 1 ? '' : 's'})
                </span>
              ) : (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Not detected on port
                </span>
              )
            ) : (
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Disabled
              </span>
            )}
          </div>

          <label className="flex items-center justify-between text-xs cursor-pointer">
            <span style={{ color: 'var(--text-secondary)' }}>
              Enable local <code className="text-[11px]">llama-server</code> models in model picker
            </span>
            <input
              type="checkbox"
              checked={llamaEnabled}
              onChange={(e) => setLlamaEnabled(e.target.checked)}
              className="h-4 w-4 accent-blue-600 cursor-pointer"
            />
          </label>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                llama.cpp Server URL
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
                Monthly Alert Limit (€ EUR)
              </label>
              <input
                type="number"
                step="0.5"
                min="0.1"
                value={budgetLimitEur}
                onChange={(e) => setBudgetLimitEur(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              Optional llama.cpp API Key (only if started with <code>--api-key</code>)
            </label>
            <input
              type="password"
              value={llamaApiKey}
              onChange={(e) => setLlamaApiKey(e.target.value)}
              placeholder="Leave blank if none"
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
            />
          </div>

          <p className="text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Tip: Run <code className="rounded px-1 py-0.5" style={{ background: 'var(--bg-subtle)' }}>llama-server -m your-model.gguf --port 8080</code> (add <code>--mmproj</code> for vision models so Snip Region works locally too).
          </p>

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="text-xs">
              {settingsMsg && <span className="text-emerald-600">{settingsMsg}</span>}
              {settingsErr && <span className="text-red-500">{settingsErr}</span>}
              {!settingsMsg && !settingsErr && llamaEnabled && llamaStatus?.error && (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {llamaStatus.error}
                </span>
              )}
            </div>
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer shrink-0"
              style={{ background: 'var(--accent)' }}
            >
              {savingSettings && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save & Test
            </button>
          </div>
        </form>

        {/* 3. Read Aloud Voice (Native macOS 0 MB RAM + Optional Local Kokoro-82M) */}
        <div
          className="rounded-xl border p-3.5 space-y-2.5"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-medium">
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

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                {ttsState.engine === 'kokoro' ? 'Kokoro Voice' : 'macOS Voice'}
              </label>
              <select
                value={ttsState.voice}
                onChange={(e) => onTtsVoiceChange(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              >
                {(ttsState.engine === 'kokoro' ? KOKORO_VOICES : ttsState.macosVoices).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} ({v.meta})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Default Speed
              </label>
              <select
                value={String(ttsState.speed)}
                onChange={(e) => onTtsSpeedChange(parseFloat(e.target.value))}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              >
                {TTS_SPEEDS.map((s) => (
                  <option key={s} value={String(s)}>
                    {s}×
                  </option>
                ))}
              </select>
            </div>
          </div>

          {ttsState.engine === 'kokoro' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Local Kokoro Server URL (OpenAI /v1/audio/speech)
                </label>
                <span
                  className={
                    ttsState.kokoroConnected ? 'text-emerald-600 font-medium' : 'text-amber-500 font-medium'
                  }
                >
                  {ttsState.kokoroConnected ? 'Connected' : 'Not running'}
                </span>
              </div>
              <input
                type="url"
                value={ttsState.kokoroUrl}
                onChange={(e) => onTtsKokoroUrlChange(e.target.value)}
                placeholder="http://127.0.0.1:8880"
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-color)' }}
              />
              <p className="text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Run Kokoro-82M (<code>af_heart</code>) outside WebKit so RAM stays tiny: e.g.{' '}
                <code className="rounded px-1 py-0.5" style={{ background: 'var(--bg-subtle)' }}>
                  uvx --from mlx-audio mlx_audio.server --port 8880
                </code>{' '}
                or Kokoro-FastAPI.
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {ttsState.engine === 'macos'
                ? 'Uses macOS system voices (0 MB RAM). Download Premium Siri voices in macOS Settings → Accessibility → Spoken Content.'
                : 'Streams audio directly from your local Kokoro process with 0 MB WASM overhead.'}
            </span>
            <button
              type="button"
              onClick={onTtsTestVoice}
              className="shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
              style={{ background: 'var(--accent)' }}
            >
              Test Voice
            </button>
          </div>
        </div>

        {/* 4. Gemini API Key Section */}
        <form onSubmit={handleSaveKey} className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-medium">
              <KeyRound className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              Gemini API Key
            </span>
            {configured ? (
              <span className="inline-flex items-center gap-1 text-emerald-600 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Connected ({maskedKey})
              </span>
            ) : (
              <span className="text-amber-500 font-medium">Not configured</span>
            )}
          </div>

          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Stored strictly on your Mac in <code className="rounded px-1 py-0.5 text-[11px]" style={{ background: 'var(--bg-subtle)' }}>.env.local</code>. Manage keys in{' '}
            <a
              href="https://aistudio.google.com/api-keys"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Google AI Studio <ExternalLink className="h-3 w-3" />
            </a>
            .
          </p>

          <div className="flex gap-2">
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={configured ? 'Paste new key to replace...' : 'AIza...'}
              className="flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-color)',
              }}
            />
            <button
              type="submit"
              disabled={savingKey || !apiKey.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
              style={{ background: 'var(--accent)' }}
            >
              {savingKey && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Key
            </button>
          </div>

          {keyMsg && <p className="text-xs text-emerald-600">{keyMsg}</p>}
          {keyErr && <p className="text-xs text-red-500">{keyErr}</p>}
        </form>

        {/* 4. Live Memory Footprint (macOS Desktop App) */}
        {memStats && (
          <div
            className="flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
          >
            <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
              <Activity className="h-3.5 w-3.5 text-emerald-600" />
              Live App Memory
            </span>
            <span className="font-mono text-[11px]" style={{ color: 'var(--text-primary)' }}>
              Total {memStats.totalMb} MB · WebKit {memStats.rendererMb} MB · Rust Core {memStats.serverMb} MB
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
