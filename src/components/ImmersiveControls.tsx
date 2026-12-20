'use client';

import React from 'react';
import { Eye, Sparkles, Type } from 'lucide-react';
import type { ImmersiveSettings, ReaderFont, ReaderTheme } from '@/types';

interface ImmersiveControlsProps {
  settings: ImmersiveSettings;
  onChange: (next: ImmersiveSettings) => void;
  isPdf: boolean;
}

const THEMES: { id: ReaderTheme; label: string; swatch: string; text: string }[] = [
  { id: 'paper', label: 'Paper', swatch: '#fbfaf7', text: '#1c1e21' },
  { id: 'sepia', label: 'Sepia', swatch: '#f5eedc', text: '#34281c' },
  { id: 'night', label: 'Night', swatch: '#161920', text: '#e6e9ef' },
  { id: 'contrast', label: 'Contrast', swatch: '#000000', text: '#ffffff' },
];

const FONTS: { id: ReaderFont; label: string; sample: string }[] = [
  { id: 'serif', label: 'Serif', sample: 'Aa' },
  { id: 'sans', label: 'Sans', sample: 'Aa' },
  { id: 'mono', label: 'Mono', sample: 'Aa' },
];

export function ImmersiveControls({ settings, onChange, isPdf }: ImmersiveControlsProps) {
  const update = <K extends keyof ImmersiveSettings>(key: K, val: ImmersiveSettings[K]) => {
    onChange({ ...settings, [key]: val });
  };

  return (
    <div
      className="w-72 rounded-2xl border p-4 shadow-2xl space-y-4"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          <Type className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          Reading Appearance
        </span>
        <button
          type="button"
          onClick={() => update('immersiveMode', !settings.immersiveMode)}
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer"
          style={{
            background: settings.immersiveMode ? 'var(--accent)' : 'var(--bg-subtle)',
            color: settings.immersiveMode ? '#ffffff' : 'var(--text-secondary)',
          }}
        >
          <Sparkles className="h-3 w-3" />
          {settings.immersiveMode ? 'Immersive On' : 'Immersive Off'}
        </button>
      </div>

      {/* Theme Swatches */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
          Theme
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => update('theme', t.id)}
              className="flex flex-col items-center gap-1 rounded-xl border py-2 text-[11px] font-medium transition-transform cursor-pointer"
              style={{
                background: t.swatch,
                color: t.text,
                borderColor: settings.theme === t.id ? 'var(--accent)' : 'var(--border-color)',
                boxShadow: settings.theme === t.id ? '0 0 0 2px var(--accent-soft)' : 'none',
              }}
            >
              <span>Aa</span>
              <span className="text-[10px] opacity-80">{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Typography Controls (for Articles, DOCX, Markdown) */}
      {!isPdf ? (
        <>
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              Font Family
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {FONTS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => update('font', f.id)}
                  className={`rounded-lg border py-1.5 text-xs font-medium cursor-pointer ${
                    f.id === 'serif' ? 'font-serif' : f.id === 'mono' ? 'font-mono' : 'font-sans'
                  }`}
                  style={{
                    background: settings.font === f.id ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: settings.font === f.id ? 'var(--accent)' : 'var(--border-color)',
                    color: settings.font === f.id ? 'var(--accent)' : 'var(--text-primary)',
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <div className="mb-1 flex justify-between text-[11px]">
                <span style={{ color: 'var(--text-secondary)' }}>Text Size</span>
                <span>{settings.fontSize}px</span>
              </div>
              <input
                type="range"
                min={14}
                max={24}
                step={1}
                value={settings.fontSize}
                onChange={(e) => update('fontSize', Number(e.target.value))}
                className="w-full accent-blue-600 cursor-pointer"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-[11px]">
                <span style={{ color: 'var(--text-secondary)' }}>Line Spacing</span>
                <span>{settings.lineHeight.toFixed(1)}</span>
              </div>
              <input
                type="range"
                min={1.4}
                max={2.1}
                step={0.1}
                value={settings.lineHeight}
                onChange={(e) => update('lineHeight', Number(e.target.value))}
                className="w-full accent-blue-600 cursor-pointer"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-[11px]">
                <span style={{ color: 'var(--text-secondary)' }}>Column Width</span>
                <span>{settings.maxWidth}ch</span>
              </div>
              <input
                type="range"
                min={56}
                max={88}
                step={2}
                value={settings.maxWidth}
                onChange={(e) => update('maxWidth', Number(e.target.value))}
                className="w-full accent-blue-600 cursor-pointer"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => update('paragraphFocus', !settings.paragraphFocus)}
            className="flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium cursor-pointer"
            style={{
              background: settings.paragraphFocus ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: settings.paragraphFocus ? 'var(--accent)' : 'var(--border-color)',
              color: settings.paragraphFocus ? 'var(--accent)' : 'var(--text-primary)',
            }}
          >
            <span className="flex items-center gap-1.5">
              <Eye className="h-3.5 w-3.5" />
              Paragraph Focus
            </span>
            <span className="text-[11px]">{settings.paragraphFocus ? 'ON' : 'OFF'}</span>
          </button>
        </>
      ) : (
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          PDF pages preserve their original layout. Use zoom controls in the top bar, or highlight text / use Snip Region for inline AI explanations.
        </p>
      )}
    </div>
  );
}
