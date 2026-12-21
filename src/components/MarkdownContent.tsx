'use client';

import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { MermaidBlock } from '@/components/MermaidBlock';

interface MarkdownContentProps {
  content: string;
  onJumpToPage?: (page: number) => void;
  onOpenLink?: (url: string) => void;
  className?: string;
}

const SAFE_MARKDOWN_SCHEMA = {
  ...defaultSchema,
  protocols: {
    ...(defaultSchema.protocols || {}),
    href: [...(defaultSchema.protocols?.href || ['http', 'https', 'mailto']), 'citation'],
  },
  tagNames: [
    ...(defaultSchema.tagNames || []),
    'details',
    'summary',
    'kbd',
    'mark',
    'sub',
    'sup',
  ],
  attributes: {
    ...(defaultSchema.attributes || {}),
    '*': [...(defaultSchema.attributes?.['*'] || []), 'align', 'valign', 'width', 'height'],
    code: [
      ...(defaultSchema.attributes?.code || []),
      ['className', /^language-/, 'math-inline', 'math-display'],
    ],
    span: [
      ...(defaultSchema.attributes?.span || []),
      ['className', /^math-/],
    ],
    div: [
      ...(defaultSchema.attributes?.div || []),
      ['className', /^math-/],
      'align',
    ],
  },
};

/**
 * Turns [p. 12] / [p. 12-14] / [page 5] citations into special markdown links
 * `citation://page/12` so clicking them scrolls straight to that page.
 */
function linkifyPageCitations(raw: string): string {
  return raw.replace(
    /\[(?:p\.?|pp\.?|page)\s*(\d+)(?:\s*[-–]\s*\d+)?\]/gi,
    (match, pageNum: string) => `[${match}](citation://page/${pageNum})`
  );
}

function extractTextFromChildren(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(extractTextFromChildren).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
    return extractTextFromChildren(children.props.children);
  }
  return '';
}

export function MarkdownContent({
  content,
  onJumpToPage,
  onOpenLink,
  className = '',
}: MarkdownContentProps) {
  const processed = useMemo(
    () => (onJumpToPage ? linkifyPageCitations(content) : content),
    [content, onJumpToPage]
  );

  return (
    <div className={`reader-prose prose prose-sm max-w-none break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, SAFE_MARKDOWN_SCHEMA],
          rehypeKatex,
        ]}
        urlTransform={(url) => {
          if (url.startsWith('citation://page/')) return url;
          if (/^(https?:|mailto:|#|\/)/i.test(url)) return url;
          return '';
        }}
        components={{
          pre: ({ children, ...props }) => {
            const childArr = React.Children.toArray(children);
            const first = childArr[0];
            if (
              React.isValidElement<{ className?: string; children?: React.ReactNode }>(first) &&
              typeof first.props.className === 'string' &&
              /\blanguage-mermaid\b/.test(first.props.className)
            ) {
              const chart = extractTextFromChildren(first.props.children).replace(/\n$/, '');
              return <MermaidBlock chart={chart} />;
            }
            return <pre {...props}>{children}</pre>;
          },
          table: ({ children, ...props }) => (
            <div className="reader-table-wrap">
              <table {...props}>{children}</table>
            </div>
          ),
          a: ({ href, children, ...props }) => {
            if (href && href.startsWith('citation://page/') && onJumpToPage) {
              const page = Number(href.replace('citation://page/', ''));
              if (!Number.isNaN(page) && page > 0) {
                return (
                  <button
                    type="button"
                    onClick={() => onJumpToPage(page)}
                    className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium mx-0.5 cursor-pointer transition-opacity hover:opacity-80 align-baseline"
                    style={{
                      background: 'var(--accent-soft)',
                      color: 'var(--accent)',
                    }}
                    title={`Jump to page ${page}`}
                  >
                    {children}
                  </button>
                );
              }
            }
            if (
              href &&
              onOpenLink &&
              (href.startsWith('http://') || href.startsWith('https://'))
            ) {
              return (
                <a
                  href={href}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    onOpenLink(href);
                  }}
                  title="Open in reader (⌘+click for browser)"
                  {...props}
                >
                  {children}
                </a>
              );
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                {children}
              </a>
            );
          },
        }}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}
