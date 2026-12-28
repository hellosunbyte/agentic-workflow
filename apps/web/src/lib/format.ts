export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Markdown without its markers, on one line, for short previews. */
export const plainText = (markdown: string) =>
  markdown
    .replace(/^[ \t]*(```.*|[-:| \t]{3,}|\*{3,})$/gm, '')
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, '')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/(?<!\w)([*_])(\S(?:[^*_]*\S)?)\1(?!\w)/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
