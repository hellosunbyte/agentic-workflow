import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChatTool } from '../lib/openai-compat';
import { runCommand } from '../lib/shell';

/**
 * The tools Control Room's built-in agent gets in its working directory. Every path stays inside
 * the directory (symlinks included). Read-only agents get list, read and search; write agents also
 * write, edit and run shell commands with the same host access as the server user, like the
 * coding CLIs in write mode.
 */

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.venv',
  '__pycache__',
  'target',
]);
const MAX_OUTPUT = 30_000;

export class ToolError extends Error {}

function clip(text: string, max = MAX_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters cut)` : text;
}

/** Resolves `p` inside `root`, refusing anything that escapes it, through symlinks too. */
export async function insideRoot(root: string, p: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  const target = path.resolve(realRoot, p || '.');
  // Resolve the longest existing ancestor; a new file's parent must still be inside.
  let existing = target;
  let rest = '';
  for (;;) {
    try {
      existing = await fs.realpath(existing);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      rest = path.join(path.basename(existing), rest);
      const parent = path.dirname(existing);
      if (parent === existing) break;
      existing = parent;
    }
  }
  const resolved = path.join(existing, rest);
  if (resolved !== realRoot && !resolved.startsWith(realRoot + path.sep))
    throw new ToolError(`${p} is outside the working directory`);
  return resolved;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string') throw new ToolError(`${name} must be a string`);
  return v;
};
const optNum = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

async function listFiles(root: string, args: Record<string, unknown>): Promise<string> {
  const realRoot = await fs.realpath(root);
  const start = await insideRoot(root, typeof args.path === 'string' ? args.path : '.');
  const depth = Math.min(6, Math.max(1, optNum(args.depth, 2)));
  const out: string[] = [];
  const walk = async (dir: string, level: number) => {
    if (out.length >= 800) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= 800) break;
      const rel = path.relative(realRoot, path.join(dir, e.name));
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        if (level < depth && !SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), level + 1);
      } else out.push(rel);
    }
  };
  await walk(start, 1);
  return out.length
    ? out.join('\n') + (out.length >= 800 ? '\n… (listing cut at 800 entries)' : '')
    : '(empty)';
}

async function readFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = await insideRoot(root, str(args.path, 'path'));
  const text = await fs.readFile(file, 'utf8');
  const lines = text.split('\n');
  const offset = Math.max(1, Math.floor(optNum(args.offset, 1)));
  const limit = Math.min(2000, Math.max(1, Math.floor(optNum(args.limit, 600))));
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const body = slice.map((l, i) => `${String(offset + i).padStart(5)}  ${l}`).join('\n');
  const more = offset - 1 + limit < lines.length ? `\n… (${lines.length} lines; continue with offset)` : '';
  return clip(body + more);
}

function search(root: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const pattern = str(args.pattern, 'pattern');
  return (async () => {
    const realRoot = await fs.realpath(root);
    const target = await insideRoot(root, typeof args.path === 'string' ? args.path : '.');
    const grepArgs = ['-rnIE', ...[...SKIP_DIRS].map((d) => `--exclude-dir=${d}`)];
    if (typeof args.glob === 'string' && args.glob) grepArgs.push(`--include=${args.glob}`);
    // Relative target from the root, so results come back as relative paths.
    grepArgs.push('-e', pattern, '--', path.relative(realRoot, target) || '.');
    return new Promise<string>((resolve, reject) => {
      const child = spawn('grep', grepArgs, { cwd: realRoot, signal });
      let out = '';
      child.stdout.on('data', (b: Buffer) => {
        if (out.length < MAX_OUTPUT * 2) out += b.toString();
      });
      child.stderr.on('data', () => undefined);
      child.on('error', (e) => (signal?.aborted ? reject(e) : resolve(`search failed: ${e.message}`)));
      child.on('close', () => {
        const lines = out
          .split('\n')
          .filter(Boolean)
          .slice(0, 300)
          .map((l) => l.replace(/^\.\//, ''));
        resolve(lines.length ? clip(lines.join('\n')) : 'No matches');
      });
    });
  })();
}

async function writeFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = await insideRoot(root, str(args.path, 'path'));
  const content = str(args.content, 'content');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return `Wrote ${path.relative(await fs.realpath(root), file)} (${content.split('\n').length} lines)`;
}

async function editFile(root: string, args: Record<string, unknown>): Promise<string> {
  const file = await insideRoot(root, str(args.path, 'path'));
  const oldText = str(args.old_text, 'old_text');
  const newText = str(args.new_text, 'new_text');
  if (!oldText) throw new ToolError('old_text must not be empty; use write_file to create a file');
  const text = await fs.readFile(file, 'utf8');
  const first = text.indexOf(oldText);
  if (first < 0) throw new ToolError('old_text was not found; read the file again and copy it exactly');
  if (text.indexOf(oldText, first + 1) >= 0)
    throw new ToolError('old_text occurs more than once; include more surrounding lines');
  await fs.writeFile(file, text.slice(0, first) + newText + text.slice(first + oldText.length));
  return `Edited ${path.relative(await fs.realpath(root), file)}`;
}

async function runShell(root: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const command = str(args.command, 'command');
  const seconds = Math.min(900, Math.max(1, optNum(args.timeout_seconds, 180)));
  const r = await runCommand(command, root, { timeoutMs: seconds * 1000, maxChars: MAX_OUTPUT, signal });
  const status = r.timedOut ? `timed out after ${seconds}s` : `exit code ${r.code}`;
  return `${status}\n${r.output || '(no output)'}`;
}

const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const READ_TOOLS: ChatTool[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files and folders (folders end with /). Skips .git and node_modules contents.',
      parameters: schema(
        {
          path: { type: 'string', description: 'Folder relative to the working directory; default "."' },
          depth: { type: 'integer', description: 'How many levels deep, 1-6; default 2' },
        },
        [],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file with line numbers. Long files: page with offset and limit.',
      parameters: schema(
        {
          path: { type: 'string' },
          offset: { type: 'integer', description: 'First line, from 1' },
          limit: { type: 'integer', description: 'Number of lines, default 600' },
        },
        ['path'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description:
        'Search file contents with an extended regular expression (grep -E). Returns file:line:text.',
      parameters: schema(
        {
          pattern: { type: 'string' },
          path: { type: 'string', description: 'Folder or file to search; default "."' },
          glob: { type: 'string', description: 'Only file names matching this, e.g. *.ts' },
        },
        ['pattern'],
      ),
    },
  },
];

const WRITE_TOOLS: ChatTool[] = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file with the full content given.',
      parameters: schema({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace one exact, unique occurrence of old_text with new_text in a file. Copy old_text exactly, including indentation.',
      parameters: schema(
        { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        ['path', 'old_text', 'new_text'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description:
        'Run a shell command (bash) in the working directory, e.g. tests, builds, git status. Non-interactive.',
      parameters: schema(
        {
          command: { type: 'string' },
          timeout_seconds: { type: 'integer', description: 'Default 180, max 900' },
        },
        ['command'],
      ),
    },
  },
];

export function toolsFor(access: 'read-only' | 'write'): ChatTool[] {
  return access === 'write' ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS;
}

/** One-line description of a call, for the activity feed. */
export function describeCall(name: string, args: Record<string, unknown>): string {
  const target = (args.path ?? args.pattern ?? args.command ?? '') as string;
  const label: Record<string, string> = {
    list_files: 'Listing',
    read_file: 'Reading',
    search: 'Searching',
    write_file: 'Writing',
    edit_file: 'Editing',
    run_command: 'Running',
  };
  return `${label[name] ?? name} ${String(target).slice(0, 120)}`.trim();
}

/** Runs one tool call. Errors come back as text so the model can correct itself. */
export async function runTool(
  root: string,
  access: 'read-only' | 'write',
  name: string,
  rawArgs: string,
  signal?: AbortSignal,
): Promise<string> {
  let args: Record<string, unknown>;
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error('not an object');
  } catch {
    return `Error: the arguments for ${name} are not a JSON object`;
  }
  const allowed = toolsFor(access).some((t) => t.function.name === name);
  if (!allowed)
    return `Error: ${name} is not available${access === 'read-only' ? ' (read-only access)' : ''}`;
  try {
    switch (name) {
      case 'list_files':
        return await listFiles(root, args);
      case 'read_file':
        return await readFile(root, args);
      case 'search':
        return await search(root, args, signal);
      case 'write_file':
        return await writeFile(root, args);
      case 'edit_file':
        return await editFile(root, args);
      case 'run_command':
        return await runShell(root, args, signal);
      default:
        return `Error: unknown tool ${name}`;
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return `Error: no such file or folder: ${String(args.path ?? '')}`;
    if (code === 'EISDIR') return `Error: ${String(args.path ?? '')} is a folder; use list_files`;
    return `Error: ${(e as Error).message}`;
  }
}
