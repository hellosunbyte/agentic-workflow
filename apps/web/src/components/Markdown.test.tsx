import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { plainText } from '../lib/format';
import { Markdown } from './Markdown';

const html = (source: string) => render(<Markdown source={source} />).container.firstElementChild!;

describe('Markdown', () => {
  it('nests bullets under numbered items and keeps one list across blank lines', () => {
    const el = html(
      '1. **Port it**\n   - keep physics\n   - rewrite input\n\n2. **Remake it**\n\n   Slower.',
    );
    const lists = el.querySelectorAll('ol');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.children).toHaveLength(2);
    expect(within(lists[0]!.children[0] as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Port it').tagName).toBe('STRONG');
    const second = [...lists[0]!.children[1]!.querySelectorAll('p')];
    expect(second.map((p) => p.textContent)).toEqual(['Remake it', 'Slower.']);
    expect(el.textContent).not.toMatch(/\*|- /);
  });

  it('continues the numbering when a list is interrupted', () => {
    const lists = html('1. First\n- detail\n\n2. Second').querySelectorAll('ol');
    expect(lists).toHaveLength(2);
    expect(lists[1]).toHaveAttribute('start', '2');
  });

  it('renders tables, with inline formatting in cells', () => {
    html('Compare:\n| Option | Cost |\n| --- | ---: |\n| **A** | low |\n| B |');
    expect(screen.getByText('Compare:').tagName).toBe('P');
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Option', 'Cost']);
    expect(screen.getAllByRole('cell').map((c) => c.textContent)).toEqual(['A', 'low', 'B', '']);
    expect(screen.getByText('A').tagName).toBe('STRONG');
  });

  it('leaves identifiers, sums and unfinished markers as written', () => {
    const el = html('Rename my_var_name, 2*3*4 and **open');
    expect(el).toHaveTextContent('Rename my_var_name, 2*3*4 and **open');
    expect(el.querySelector('em, strong')).toBeNull();
  });

  it('handles emphasis inside bold, and code blocks inside lists', () => {
    const el = html('- **very *big* change**\n  ```ts\n  const a = 1;\n    b();\n  ```\n***both***');
    expect(screen.getByText('big').tagName).toBe('EM');
    expect(el.querySelector('pre')!.textContent).toBe('const a = 1;\n  b();');
    expect(el.querySelector('strong > em:only-child')).not.toBeNull();
  });

  it('never outputs HTML or unsafe links from the text', () => {
    const el = html('<img src=x onerror=alert(1)> [click](javascript:alert(1)) [ok](https://example.com)');
    expect(el.querySelector('img')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });
});

describe('plainText', () => {
  it('drops the markers for one-line previews', () => {
    expect(
      plainText('## Options\n\n- **Port** the `engine`\n- *Remake* my_var_name, see [docs](https://x.dev)'),
    ).toBe('Options Port the engine Remake my_var_name, see docs');
  });
});
