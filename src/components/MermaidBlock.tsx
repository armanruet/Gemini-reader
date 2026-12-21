'use client';

import React, { useEffect, useId, useState } from 'react';
import { Code2, Eye, Loader2 } from 'lucide-react';

interface MermaidBlockProps {
  chart: string;
}

function getActiveTheme(): 'paper' | 'sepia' | 'night' | 'contrast' {
  if (typeof document === 'undefined') return 'paper';
  const attr = document
    .querySelector('[data-reader-theme]')
    ?.getAttribute('data-reader-theme');
  if (attr === 'sepia' || attr === 'night' || attr === 'contrast') return attr;
  return 'paper';
}

export function MermaidBlock({ chart }: MermaidBlockProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [theme, setTheme] = useState<'paper' | 'sepia' | 'night' | 'contrast'>(() =>
    getActiveTheme()
  );

  // Re-render Mermaid diagram cleanly whenever the user switches reader theme
  useEffect(() => {
    const el = document.querySelector('[data-reader-theme]');
    if (!el) return;
    const obs = new MutationObserver(() => {
      setTheme(getActiveTheme());
    });
    obs.observe(el, { attributes: true, attributeFilter: ['data-reader-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const code = chart.trim();
    if (!code) return;

    async function renderDiagram() {
      try {
        const { default: mermaid } = await import('mermaid');
        if (cancelled) return;

        const isDark = theme === 'night' || theme === 'contrast';
        const isSepia = theme === 'sepia';

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: isDark ? 'dark' : 'base',
          themeVariables: isDark
            ? {
                primaryColor: '#1e293b',
                primaryTextColor: '#e6e9ef',
                primaryBorderColor: '#475569',
                lineColor: '#94a3b8',
                secondaryColor: '#0f172a',
                tertiaryColor: '#1e222b',
              }
            : isSepia
              ? {
                  primaryColor: '#efe5cf',
                  primaryTextColor: '#34281c',
                  primaryBorderColor: '#b45309',
                  lineColor: '#7c5d3a',
                  secondaryColor: '#f5eedc',
                  tertiaryColor: '#faf5e8',
                }
              : {
                  primaryColor: '#eff6ff',
                  primaryTextColor: '#1c1e21',
                  primaryBorderColor: '#93c5fd',
                  lineColor: '#64748b',
                  secondaryColor: '#f8fafc',
                  tertiaryColor: '#ffffff',
                },
          flowchart: {
            useMaxWidth: true,
            curve: 'basis',
          },
        });

        const uniqueId = `mmd-${reactId}-${Date.now().toString(36)}`;
        const rendered = await mermaid.render(uniqueId, code);
        if (!cancelled) {
          setSvg(rendered.svg);
          setError(null);
        }
      } catch (err) {
        // Remove any orphaned Mermaid error SVG nodes left in document.body
        document.querySelectorAll('div[id^="dmmd-"], svg[id^="mmd-"]').forEach((el) => {
          if (el.parentElement === document.body) el.remove();
        });
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : 'Invalid Mermaid syntax');
        }
      }
    }

    const timer = window.setTimeout(() => {
      void renderDiagram();
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [chart, theme, reactId]);

  return (
    <div
      className="not-prose my-4 overflow-hidden rounded-xl border"
      style={{
        background: 'var(--bg-elevated)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
        style={{
          background: 'var(--bg-subtle)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="font-medium uppercase tracking-wider text-[10px]">Mermaid Diagram</span>
        {!error && (
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            {showCode ? (
              <>
                <Eye className="h-3 w-3" />
                Diagram
              </>
            ) : (
              <>
                <Code2 className="h-3 w-3" />
                Source
              </>
            )}
          </button>
        )}
      </div>

      {showCode || error ? (
        <div className="p-3">
          {error && (
            <div className="mb-2 text-[11px] text-amber-600">
              Could not render diagram ({error}). Showing source:
            </div>
          )}
          <pre
            className="overflow-x-auto whitespace-pre rounded-lg p-3 font-mono text-xs leading-relaxed"
            style={{
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
            }}
          >
            <code>{chart}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="mermaid-svg-host flex justify-center overflow-x-auto p-4"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div
          className="flex items-center justify-center gap-2 py-8 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
          Rendering diagram…
        </div>
      )}
    </div>
  );
}
