import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { normalizeMathMarkdown } from '../lib/mathMarkdownNormalizer';

interface RichMathTextProps {
  content: string | null | undefined;
  dir?: 'ltr' | 'rtl' | 'auto';
  className?: string;
  inline?: boolean;
}

export function RichMathText({
  content,
  dir = 'auto',
  className = '',
  inline = false,
}: RichMathTextProps) {
  const normalized = useMemo(() => normalizeMathMarkdown(content), [content]);

  if (!normalized) return null;

  const Wrapper = inline ? 'span' : 'div';

  return (
    <Wrapper
      dir={dir}
      className={`ph-rich-math min-w-0 break-words ${inline ? 'inline align-baseline' : 'block space-y-2'} ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
        components={{
          p: ({ children }) =>
            inline ? (
              <span className="leading-relaxed">{children}</span>
            ) : (
              <p className="leading-relaxed text-[var(--ph-text)]">{children}</p>
            ),
          h1: ({ children }) => (
            <h3 className="text-base font-bold text-[var(--ph-primary)] pt-1">{children}</h3>
          ),
          h2: ({ children }) => (
            <h4 className="text-sm font-bold text-[var(--ph-primary)] pt-1">{children}</h4>
          ),
          h3: ({ children }) => (
            <h5 className="text-sm font-semibold text-[var(--ph-primary)] pt-1.5">{children}</h5>
          ),
          h4: ({ children }) => (
            <h6 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-muted)] pt-1">
              {children}
            </h6>
          ),
          ul: ({ children }) => (
            <ul className="list-disc ps-5 space-y-1 text-[var(--ph-text)]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal ps-5 space-y-1 text-[var(--ph-text)]">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          hr: () => <hr className="my-2.5 border-t border-[var(--ph-border)]" />,
          strong: ({ children }) => (
            <strong className="font-semibold text-[var(--ph-text)]">{children}</strong>
          ),
          em: ({ children }) => <em className="italic text-[var(--ph-text)]">{children}</em>,
          blockquote: ({ children }) => (
            <blockquote className="border-s-2 border-[var(--ph-primary)] ps-3 py-0.5 text-[var(--ph-text-muted)] bg-[var(--ph-surface-subtle)]/50 rounded-e">
              {children}
            </blockquote>
          ),
          code: ({ className: codeClassName, children }) => {
            const isBlock = Boolean(codeClassName && codeClassName.includes('language-'));
            if (isBlock) {
              return (
                <code
                  dir="ltr"
                  className="block w-full overflow-x-auto rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)] p-3 text-xs font-mono-tabular text-start"
                >
                  {children}
                </code>
              );
            }
            return (
              <code
                dir="ltr"
                className="px-1 py-0.5 rounded bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)] font-mono-tabular text-[0.9em]"
              >
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-lg border border-[var(--ph-border)] my-2">
              <table className="w-full text-xs text-start border-collapse">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="py-2 px-3 font-semibold text-start border-b border-[var(--ph-border)]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="py-2 px-3 border-b border-[var(--ph-border)]">{children}</td>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </Wrapper>
  );
}
