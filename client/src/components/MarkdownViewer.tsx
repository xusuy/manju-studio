import React, { useMemo } from 'react';
import { cn } from '../utils/format';

interface MarkdownViewerProps {
  content: string;
  className?: string;
}

function renderInline(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  // Matches **bold**, `code`, and [label](url)
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push(
        <strong key={key++} className="font-semibold text-zinc-100">
          {raw.slice(2, -2)}
        </strong>
      );
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push(
        <code
          key={key++}
          className="rounded border border-white/[0.08] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[0.88em] text-[#F3C363]"
        >
          {raw.slice(1, -1)}
        </code>
      );
    } else if (raw.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(raw);
      if (m) {
        const href = m[2];
        const safeHref = /^https?:|^\/|^#/.test(href) ? href : '#';
        tokens.push(
          <a
            key={key++}
            href={safeHref}
            target={safeHref.startsWith('http') ? '_blank' : undefined}
            rel={safeHref.startsWith('http') ? 'noreferrer' : undefined}
            className="text-[#38BDF8] underline decoration-[#38BDF8]/40 underline-offset-2 transition hover:decoration-[#38BDF8]"
          >
            {m[1]}
          </a>
        );
      } else {
        tokens.push(raw);
      }
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ type: 'code', lang, code: buf.join('\n') });
      continue;
    }

    // Heading
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2] });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: buf });
      continue;
    }

    // Markdown table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());

      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', text: buf.join('\n') });
  }

  return blocks;
}

export const MarkdownViewer: React.FC<MarkdownViewerProps> = ({ content, className }) => {
  const blocks = useMemo(() => parseBlocks(content || ''), [content]);

  if (!content.trim()) {
    return (
      <div className={cn('rounded-lg border border-dashed border-white/10 p-6 text-center text-xs text-zinc-500', className)}>
        暂无文件内容，可切换至 Markdown 源码模式新建或使用 Agent 生成。
      </div>
    );
  }

  return (
    <div className={cn('space-y-3 text-[13.5px] leading-relaxed text-zinc-300', className)}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'border-b border-white/[0.08] pb-2 text-lg font-semibold text-zinc-50'
                : block.level === 2
                ? 'pt-2 text-[15px] font-semibold text-[#F3C363]'
                : block.level === 3
                ? 'pt-1 text-sm font-semibold text-zinc-100'
                : 'text-[13px] font-semibold text-zinc-200';
            return (
              <h4 key={idx} className={cls}>
                {renderInline(block.text)}
              </h4>
            );
          }
          case 'hr':
            return <hr key={idx} className="my-3 border-white/[0.08]" />;
          case 'code':
            return (
              <div key={idx} className="overflow-hidden rounded-lg border border-white/[0.08] bg-[#0B0C10]">
                {block.lang && (
                  <div className="border-b border-white/[0.06] px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    {block.lang}
                  </div>
                )}
                <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-zinc-200">
                  <code>{block.code}</code>
                </pre>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-[#E5A93C]/50 bg-[#E5A93C]/[0.05] px-3.5 py-2 text-[13px] text-zinc-300"
              >
                {block.lines.map((l, li) => (
                  <p key={li}>{renderInline(l)}</p>
                ))}
              </blockquote>
            );
          case 'table':
            return (
              <div key={idx} className="overflow-x-auto rounded-lg border border-white/[0.08]">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead className="bg-white/[0.04] text-zinc-200">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th
                          key={hi}
                          className="border-b border-white/[0.08] px-3 py-2 font-medium whitespace-nowrap"
                        >
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="border-b border-white/[0.05] last:border-b-0 hover:bg-white/[0.02]">
                        {block.headers.map((_, ci) => (
                          <td key={ci} className="px-3 py-2 align-top text-zinc-300">
                            {renderInline(row[ci] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-5 text-zinc-300">
                {block.items.map((item, ii) => (
                  <li key={ii}>{renderInline(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-5 text-zinc-300">
                {block.items.map((item, ii) => (
                  <li key={ii}>{renderInline(item)}</li>
                ))}
              </ol>
            );
          case 'paragraph':
          default:
            return (
              <p key={idx} className="whitespace-pre-wrap">
                {renderInline(block.text)}
              </p>
            );
        }
      })}
    </div>
  );
};
