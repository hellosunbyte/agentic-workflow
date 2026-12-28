import type { AppEvent, Decision } from '@control-room/shared';
import type { Config } from '../config';
import type { EngineHooks } from '../context';
import type { Store } from '../db/store';
import type { Bus } from '../lib/bus';
import { answerDecision } from './decisions';

const API = 'https://api.telegram.org';

/** Events worth a push notification besides decisions. */
const NOTIFY_TYPES = new Set(['plan.ready', 'plan.failed', 'project.done', 'usage.limited']);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Fetch = typeof fetch;

/**
 * Telegram notifications: every new decision is sent with one button per option, and a
 * button press answers it (the bot long-polls Telegram; no public URL needed). Only messages
 * from the configured chat are accepted. Token and chat id come from Settings or .env.
 */
export class TelegramNotifier {
  private notified = new Set<string>();
  private offset = 0;
  private stopped = false;
  private polling: Promise<void> | null = null;
  private abort = new AbortController();

  constructor(
    private store: Store,
    private bus: Bus,
    private config: Config,
    private hooks: EngineHooks,
    private fetchImpl: Fetch = fetch,
  ) {}

  private creds() {
    const s = this.store.getSettings();
    return {
      token: s.telegramBotToken || this.config.TELEGRAM_BOT_TOKEN,
      chatId: s.telegramChatId || this.config.TELEGRAM_CHAT_ID,
      appUrl: (s.appUrl || this.config.APP_URL).replace(/\/$/, ''),
    };
  }

  enabled() {
    const c = this.creds();
    return Boolean(c.token && c.chatId);
  }

  start() {
    // Don't re-send decisions that were open before this start.
    for (const d of this.store.listDecisions({ status: 'open' })) this.notified.add(d.id);
    this.bus.subscribe((e) => void this.onEvent(e).catch((err) => console.error('telegram:', err.message)));
    this.polling = this.poll();
  }

  async stop() {
    this.stopped = true;
    this.abort.abort();
    await this.polling?.catch(() => undefined);
  }

  private async call(method: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const { token } = this.creds();
    const res = await this.fetchImpl(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const data = (await res.json()) as { ok: boolean; result?: unknown; description?: string };
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description ?? res.status}`);
    return data.result;
  }

  async send(text: string, buttons?: { text: string; data: string }[][]) {
    const { chatId } = this.creds();
    await this.call('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: buttons
        ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) }
        : undefined,
    });
  }

  private link(projectId: string | null, path: string) {
    const { appUrl } = this.creds();
    return appUrl && projectId
      ? `\n\n<a href="${esc(`${appUrl}/projects/${projectId}/${path}`)}">Open in Control Room</a>`
      : '';
  }

  async onEvent(e: AppEvent) {
    if (!this.enabled() || !e.projectId) return;
    const project = this.store.getProject(e.projectId);
    if (!project) return;
    if (e.type === 'decision.created') {
      for (const d of this.store.listDecisions({ projectId: e.projectId, status: 'open' })) {
        if (this.notified.has(d.id)) continue;
        this.notified.add(d.id);
        await this.sendDecision(d, project.name);
      }
    } else if (NOTIFY_TYPES.has(e.type)) {
      await this.send(`<b>${esc(project.name)}</b>\n${esc(e.message)}${this.link(e.projectId, 'canvas')}`);
    }
  }

  async sendDecision(d: Decision, projectName: string) {
    const lines = [
      `<b>${esc(projectName)}</b> · ${esc(d.from)} asks (${esc(d.ref)})`,
      `<b>${esc(d.title)}</b>`,
      d.context ? esc(d.context) : '',
      d.options
        .map(
          (o, i) =>
            `${i + 1}. ${esc(o.label)}${d.recommended === i ? ' (recommended)' : ''}${o.detail ? ` — ${esc(o.detail)}` : ''}`,
        )
        .join('\n'),
    ].filter(Boolean);
    await this.send(
      lines.join('\n\n') + this.link(d.projectId, `decisions?d=${d.id}`),
      d.options.map((o, i) => [{ text: `${i + 1}. ${o.label}`.slice(0, 60), data: `d:${d.id}:${i}` }]),
    );
  }

  /** Long-polls for button presses. Sleeps while Telegram isn't configured. */
  private async poll() {
    while (!this.stopped) {
      if (!this.enabled()) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      try {
        const updates = (await this.call(
          'getUpdates',
          { offset: this.offset, timeout: 25, allowed_updates: ['callback_query'] },
          this.abort.signal,
        )) as TelegramUpdate[];
        for (const u of updates) {
          this.offset = u.update_id + 1;
          if (u.callback_query) await this.onButton(u.callback_query);
        }
      } catch (err) {
        if (this.stopped) return;
        console.error('telegram poll:', (err as Error).message);
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
  }

  async onButton(q: NonNullable<TelegramUpdate['callback_query']>) {
    const { chatId } = this.creds();
    const fromChat = String(q.message?.chat.id ?? '');
    const m = /^d:([\w-]+):(\d+)$/.exec(q.data ?? '');
    let reply = 'Unknown action';
    if (fromChat !== String(chatId)) reply = 'Not allowed from this chat';
    else if (m) {
      try {
        const d = await answerDecision(this.store, this.hooks, m[1]!, Number(m[2]), '', 'telegram');
        const label = d.options[d.answer!.optionIndex]!.label;
        reply = `Sent: ${label}`;
        if (q.message) {
          await this.call('editMessageReplyMarkup', {
            chat_id: q.message.chat.id,
            message_id: q.message.message_id,
            reply_markup: { inline_keyboard: [[{ text: `✓ ${label}`.slice(0, 60), callback_data: 'noop' }]] },
          }).catch(() => undefined);
        }
      } catch (e) {
        reply = (e as Error).message;
      }
    }
    await this.call('answerCallbackQuery', { callback_query_id: q.id, text: reply }).catch(() => undefined);
  }
}

interface TelegramUpdate {
  update_id: number;
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id: number; chat: { id: number | string } };
  };
}
