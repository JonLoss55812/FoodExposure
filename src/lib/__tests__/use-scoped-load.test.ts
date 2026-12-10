import { act, renderHook } from '@testing-library/react';
import { useScopedLoad } from '../use-scoped-load';

type Props = {
  scope: (string | null)[];
  enabled?: boolean;
  load: () => Promise<void>;
  onError?: (err: unknown) => void;
};

function setup(initial: Props) {
  return renderHook((props: Props) => useScopedLoad(props), { initialProps: initial });
}

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error('read failed'));

describe('useScopedLoad', () => {
  it('is loading until the first load settles', async () => {
    const { result } = setup({ scope: ['fam', 'a'], load: ok });
    expect(result.current.loading).toBe(true);
    await act(() => result.current.reload());
    expect(result.current.loading).toBe(false);
    expect(result.current.failedForScope).toBe(false);
  });

  it('when disabled, settles loading without calling load', async () => {
    const load = jest.fn(ok);
    const { result } = setup({ scope: ['fam', null], enabled: false, load });
    await act(() => result.current.reload());
    expect(load).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it('a failed first load reports a failure for the scope and calls onError', async () => {
    const onError = jest.fn();
    const { result } = setup({ scope: ['fam', 'a'], load: fail, onError });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(true);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'read failed' }));
    expect(result.current.loading).toBe(false);
  });

  it('a failed refresh of the same scope keeps the data (no failure state)', async () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: ok });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'a'], load: fail });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(false);
  });

  it('a failed load after a scope switch reports a failure', async () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: ok });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'b'], load: fail });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(true);
  });

  it('compares every key in the scope, not only the last', async () => {
    const { result, rerender } = setup({ scope: ['fam1', null], load: ok });
    await act(() => result.current.reload());
    rerender({ scope: ['fam2', null], load: fail });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(true);
  });

  it('a later success clears the failure', async () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: fail });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'a'], load: ok });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(false);
  });

  it('a success clears the failure flag itself, not only the scope it compares', async () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: fail });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'b'], load: ok });
    await act(() => result.current.reload());
    // Switched to c, whose load has not settled yet: nothing has failed for it.
    rerender({ scope: ['fam', 'c'], load: ok });
    expect(result.current.failedForScope).toBe(false);
  });

  it('records the scope the load started for, not the one current when it resolves', async () => {
    let resolve!: () => void;
    const slow = () => new Promise<void>((r) => { resolve = r; });
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: slow });
    let pending!: Promise<void>;
    act(() => { pending = result.current.reload(); });
    // The selection moves to b while a's read is in flight; a's data lands.
    rerender({ scope: ['fam', 'b'], load: slow });
    await act(async () => { resolve(); await pending; });
    // b's own load then fails: what is on screen is a's, so say so.
    rerender({ scope: ['fam', 'b'], load: fail });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(true);
  });

  it("keeps reporting the failure while a retry is in flight, so the old scope's data is not shown as the new one's", async () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: ok });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'b'], load: fail });
    await act(() => result.current.reload());
    expect(result.current.failedForScope).toBe(true);

    // Try Again: until b's read lands, what is on screen is still a's.
    let resolve!: () => void;
    rerender({ scope: ['fam', 'b'], load: () => new Promise<void>((r) => { resolve = r; }) });
    let pending!: Promise<void>;
    act(() => { pending = result.current.reload(); });
    expect(result.current.failedForScope).toBe(true);

    await act(async () => { resolve(); await pending; });
    expect(result.current.failedForScope).toBe(false);
  });

  it('does not show the spinner again on a later load', async () => {
    let resolve!: () => void;
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: ok });
    await act(() => result.current.reload());
    rerender({ scope: ['fam', 'a'], load: () => new Promise<void>((r) => { resolve = r; }) });
    let pending!: Promise<void>;
    act(() => { pending = result.current.reload(); });
    expect(result.current.loading).toBe(false);
    await act(async () => { resolve(); await pending; });
  });

  it('keeps reload stable across renders when only onError changes', () => {
    const { result, rerender } = setup({ scope: ['fam', 'a'], load: ok, onError: () => {} });
    const first = result.current.reload;
    rerender({ scope: ['fam', 'a'], load: ok, onError: () => {} });
    expect(result.current.reload).toBe(first);
  });
});
