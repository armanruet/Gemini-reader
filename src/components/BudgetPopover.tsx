'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Coins, Loader2 } from 'lucide-react';
import type { AppSettings, UsageSummary } from '@/types';

interface BudgetPopoverProps {
  usage: UsageSummary | null;
  appSettings: AppSettings;
  onLimitSaved: () => Promise<void>;
}

export function BudgetPopover({ usage, appSettings, onLimitSaved }: BudgetPopoverProps) {
  const [limitInput, setLimitInput] = useState(String(appSettings.budgetLimitEur ?? 3));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setLimitInput(String(appSettings.budgetLimitEur ?? 3));
  }, [appSettings.budgetLimitEur]);

  const spentEur = usage?.monthEstimatedCostEur ?? 0;
  const limitEur = usage?.budgetLimitEur ?? appSettings.budgetLimitEur ?? 3;
  const pct = Math.min(100, limitEur > 0 ? (spentEur / limitEur) * 100 : 0);
  const isExceeded = spentEur >= limitEur;
  const isNear = !isExceeded && pct >= 80;

  const handleSaveLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(limitInput);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setFeedback({ type: 'err', text: 'Enter a positive EUR amount.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            llamaEnabled: appSettings.llamaEnabled,
            llamaBaseUrl: appSettings.llamaBaseUrl,
            llamaApiKey: appSettings.llamaApiKey,
            budgetLimitEur: parsed,
          },
        }),
      });
      if (!res.ok) throw new Error('Could not update limit.');
      await onLimitSaved();
      setFeedback({ type: 'ok', text: `Alert limit set to €${parsed.toFixed(2)}` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save limit.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="w-80 rounded-2xl border p-4 shadow-2xl space-y-3"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: isExceeded ? 'rgba(239, 68, 68, 0.5)' : 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between text-xs font-medium">
        <span className="flex items-center gap-1.5">
          <Coins className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          Gemini API Spend (Month)
        </span>
        {isExceeded ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-600">
            <AlertTriangle className="h-3 w-3" />
            Over limit
          </span>
        ) : isNear ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600">
            Near limit
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600">
            Within budget
          </span>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <div className="text-lg font-bold">
            €{spentEur.toFixed(3)}
            <span className="ml-1 text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
              / €{limitEur.toFixed(2)}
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

      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-lg p-2" style={{ background: 'var(--bg-surface)' }}>
          <div className="text-xs font-semibold">{usage?.monthRequests ?? 0}</div>
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Requests
          </div>
        </div>
        <div className="rounded-lg p-2" style={{ background: 'var(--bg-surface)' }}>
          <div className="text-xs font-semibold">
            {(((usage?.totalPromptTokens ?? 0) + (usage?.totalOutputTokens ?? 0)) / 1000).toFixed(1)}k
          </div>
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Tokens
          </div>
        </div>
        <div className="rounded-lg p-2" style={{ background: 'var(--bg-surface)' }}>
          <div className="text-xs font-semibold">${(usage?.monthEstimatedCostUsd ?? 0).toFixed(3)}</div>
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Est. USD
          </div>
        </div>
      </div>

      {/* Inline Monthly Alert Limit (Gemini API only) */}
      <form
        onSubmit={handleSaveLimit}
        className="flex items-center justify-between gap-2 border-t pt-2.5"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <label className="text-[11px] font-medium shrink-0" style={{ color: 'var(--text-secondary)' }}>
          Alert limit (€)
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            step="0.5"
            min="0.1"
            value={limitInput}
            onChange={(e) => setLimitInput(e.target.value)}
            className="w-16 rounded-lg border px-2 py-1 text-xs outline-none"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40 cursor-pointer"
            style={{ background: 'var(--accent)' }}
          >
            {saving && <Loader2 className="h-3 w-3 animate-spin" />}
            Save
          </button>
        </div>
      </form>

      {feedback && (
        <div
          className={`text-[11px] ${
            feedback.type === 'err' ? 'text-red-500' : 'text-emerald-600'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <p className="text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        Estimated from Gemini API tokens only (local llama.cpp chats cost €0.00).
      </p>
    </div>
  );
}
