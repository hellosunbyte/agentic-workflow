import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider, useResource } from './live';

class TestEventSource {
  static instances: TestEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {
    TestEventSource.instances.push(this);
  }
}

let value: string;
let visible: 'visible' | 'hidden';
const response = (value: string) => new Response(JSON.stringify({ value }));

beforeEach(() => {
  vi.useFakeTimers();
  value = 'planning';
  visible = 'visible';
  TestEventSource.instances = [];
  vi.stubGlobal('EventSource', TestEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response(value)),
  );
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function resource() {
  const view = renderHook(() => useResource<{ value: string }>('/state'), { wrapper: LiveProvider });
  await act(async () => {});
  expect(view.result.current.data?.value).toBe('planning');
  return view;
}

describe('Live state recovery', () => {
  it('refreshes on initial stream open and reconnect without needing another event', async () => {
    const view = await resource();
    const source = TestEventSource.instances[0]!;
    value = 'question';
    await act(async () => source.onopen?.());
    expect(view.result.current.data?.value).toBe('question');
    // The plan finished during an interruption; the server reopens without replaying it.
    value = 'ready';
    await act(async () => source.onopen?.());
    expect(view.result.current.data?.value).toBe('ready');
  });

  it('recovers a missed completion within ten seconds even with no stream events', async () => {
    const view = await resource();
    value = 'ready';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(view.result.current.data?.value).toBe('ready');
  });

  it('keeps the fallback working when EventSource is unavailable', async () => {
    vi.stubGlobal('EventSource', undefined);
    const view = await resource();
    value = 'ready';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(view.result.current.data?.value).toBe('ready');
  });

  it('pauses hidden-page refreshes and catches up on visibility, focus, and network return', async () => {
    const view = await resource();
    visible = 'hidden';
    value = 'ready';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    visible = 'visible';
    await act(async () => fireEvent(document, new Event('visibilitychange')));
    expect(view.result.current.data?.value).toBe('ready');
    value = 'updated';
    await act(async () => fireEvent.focus(window));
    expect(view.result.current.data?.value).toBe('updated');
    value = 'online';
    await act(async () => fireEvent(window, new Event('online')));
    expect(view.result.current.data?.value).toBe('online');
  });

  it('coalesces live events and closes the stream and timers on unmount', async () => {
    const view = await resource();
    const source = TestEventSource.instances[0]!;
    value = 'ready';
    act(() => {
      source.onmessage?.();
      source.onmessage?.();
      source.onmessage?.();
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.result.current.data?.value).toBe('ready');
    view.unmount();
    expect(source.close).toHaveBeenCalledOnce();
    expect(source.onopen).toBeNull();
    expect(source.onmessage).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not let an older response overwrite a fresh ready state', async () => {
    let finish!: (response: Response) => void;
    const stale = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.mocked(fetch).mockImplementationOnce(() => stale);
    const view = renderHook(() => useResource<{ value: string }>('/state'));
    value = 'ready';
    await act(async () => view.result.current.reload());
    expect(view.result.current.data?.value).toBe('ready');
    await act(async () => finish(response('planning')));
    expect(view.result.current.data?.value).toBe('ready');
  });

  it('ignores failures from requests superseded by a successful refresh', async () => {
    let fail!: (error: Error) => void;
    const stale = new Promise<Response>((_resolve, reject) => {
      fail = reject;
    });
    vi.mocked(fetch).mockImplementationOnce(() => stale);
    const view = renderHook(() => useResource<{ value: string }>('/state'));
    value = 'ready';
    await act(async () => view.result.current.reload());
    await act(async () => fail(new Error('Old connection failed')));
    expect(view.result.current.data?.value).toBe('ready');
    expect(view.result.current.error).toBeUndefined();
  });
});
