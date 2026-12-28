import type { ReactNode } from 'react';
import './Markdown.css';

/**
 * Renders the Markdown agents and people write here: headings, paragraphs, nested lists, tables,
 * quotes, fenced code, inline code, bold, italic and links. Builds React elements only (no HTML
 * injection).
 */

// Emphasis inside a word is left alone, so names like my_var_name survive.
const INLINE =
  /(`[^`]+`)|(\*\*(?=\S)[\s\S]+?\*\*(?!\*))|((?<![\w*])\*[^*\s](?:[^*]*[^*\s])?\*(?![\w*])|(?<!\w)_[^_\s](?:[^_]*[^_\s])?_(?!\w))|(\[[^\]]+\]\([^)\s]+\))/g;
const FENCE = /^\s*```[^`]*$/;
const HEADING = /^\s*(#{1,6})\s+(.*)$/;
const RULE = /^\s*(-{3,}|\*{3,})\s*$/;
const QUOTE = /^\s*>\s?/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isTable = (lines: string[], i: number) =>
  lines[i]!.includes('|') && !!lines[i + 1]?.includes('|') && TABLE_RULE.test(lines[i + 1]!);
const startsBlock = (lines: string[], i: number) =>
  [FENCE, HEADING, RULE, QUOTE, ITEM].some((re) => re.test(lines[i]!)) || isTable(lines, i);
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (m[1]) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(t.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!;
      const safe = /^(https?:|mailto:)/i.test(href!);
      out.push(
        safe ? (
          <a key={k} href={href} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          <span key={k}>{label}</span>
        ),
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Reads the list starting at line `i`; blank lines between items don't end it. */
function list(lines: string[], i: number, key: string): { node: ReactNode; next: number } {
  const marker = ITEM.exec(lines[i]!)![2]!;
  const ordered = /\d/.test(marker);
  const items: ReactNode[] = [];
  const skipBlank = (from: number) => {
    while (from < lines.length && !lines[from]!.trim()) from++;
    return from;
  };
  for (;;) {
    const at = skipBlank(i);
    const m = at < lines.length && !RULE.test(lines[at]!) ? ITEM.exec(lines[at]!) : null;
    if (!m || /\d/.test(m[2]!) !== ordered) break;
    i = at + 1;
    // What belongs to the item: anything indented under it, and text that simply wraps.
    const rest: string[] = [];
    while (i < lines.length) {
      const next = skipBlank(i);
      if (next === lines.length) break;
      const nested = indentOf(lines[next]!) > m[1]!.length;
      if (!nested && (next > i || startsBlock(lines, next))) break;
      rest.push(...lines.slice(i, next + 1));
      i = next + 1;
    }
    const pad = indentOf(rest.find((l) => l.trim()) ?? '');
    const text = m[3]!.replace(/^\[( |x)\]\s+/i, (_, c) => (c === ' ' ? '☐ ' : '☑ '));
    const k = `${key}-${items.length}`;
    items.push(
      <li key={k}>
        {rest.length
          ? blocks([text, ...rest.map((l) => l.slice(Math.min(pad, indentOf(l))))], k)
          : inline(text, k)}
      </li>,
    );
  }
  const node = ordered ? (
    <ol key={key} start={parseInt(marker, 10)}>
      {items}
    </ol>
  ) : (
    <ul key={key}>{items}</ul>
  );
  return { node, next: i };
}

function blocks(lines: string[], prefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const key = `${prefix}b${out.length}`;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (FENCE.test(line)) {
      const pad = indentOf(line);
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        const l = lines[i++]!;
        code.push(l.slice(Math.min(pad, indentOf(l))));
      }
      i++;
      out.push(
        <pre key={key}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1]!.length + 1) as 2 | 3 | 4 | 5 | 6;
      const Tag = `h${level}` as const;
      out.push(<Tag key={key}>{inline(heading[2]!, key)}</Tag>);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={key} />);
      i++;
      continue;
    }
    if (ITEM.test(line)) {
      const { node, next } = list(lines, i, key);
      out.push(node);
      i = next;
      continue;
    }
    if (QUOTE.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) quote.push(lines[i++]!.replace(QUOTE, ''));
      out.push(<blockquote key={key}>{inline(quote.join('\n'), key)}</blockquote>);
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) rows.push(cells(lines[i++]!));
      out.push(
        <table key={key}>
          <thead>
            <tr>
              {head.map((c, x) => (
                <th key={x}>{inline(c, `${key}-h${x}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, y) => (
              <tr key={y}>
                {head.map((_, x) => (
                  <td key={x}>{inline(row[x] ?? '', `${key}-${y}-${x}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) para.push(lines[i++]!);
    out.push(<p key={key}>{inline(para.join('\n'), key)}</p>);
  }
  return out;
}

export function Markdown({ source }: { source: string }) {
  const content = blocks(source.replace(/\r\n/g, '\n').split('\n'), '');
  return (
    <div className="markdown">{content.length ? content : <p className="faint">Nothing to preview.</p>}</div>
  );
}
