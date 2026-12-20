import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
const require = createRequire(import.meta.url);

function loadSynthetic() {
  const calls: any[] = [];
  const handler = vi.fn(async () => {});
  const exports = {};
  runInNewContext(readFileSync(new URL('../../src/messaging/inbound/synthetic-message.js', import.meta.url), 'utf8'), {
    exports,
    require: (name: string) => {
      if (name === '../../channel/chat-queue.js') {
        return {
          enqueueFeishuChatTask: (params: any) => {
            calls.push(params);
            return { status: 'immediate', promise: params.task() };
          },
        };
      }
      if (name === '../../core/lark-ticket.js') {
        return { withTicket: (_: unknown, run: () => unknown) => run() };
      }
      if (name === './handler-registry.js') {
        return { getInboundHandler: () => handler };
      }
      return {};
    },
    AbortController, Date, Map, Promise,
  });
  return { dispatch: (exports as any).dispatchSyntheticTextMessage, calls, handler };
}

const base = {
  cfg: {}, accountId: 'a', chatId: 'chat', senderOpenId: 'ou_x',
  syntheticMessageId: 'm1', replyToMessageId: 'card', chatType: 'p2p', runtime: {},
};

describe('synthetic message queue lane', () => {
  it('routes /approve through the commands lane', async () => {
    const { dispatch, calls } = loadSynthetic();
    await dispatch({ ...base, text: '/approve abc allow-once' });
    expect(calls[0].lane).toBe('commands');
  });

  it('keeps ordinary injected prompts on the normal lane', async () => {
    const { dispatch, calls } = loadSynthetic();
    await dispatch({ ...base, text: 'hello' });
    expect(calls[0].lane).toBe('normal');
  });
});
