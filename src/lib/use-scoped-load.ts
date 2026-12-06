import { useCallback, useRef, useState } from 'react';

/**
 * The load-failure state the v0.5.282 rule asks every reading screen to keep:
 * a failed read must not render an empty or not-found state, nor leave another
 * child's or family's data on screen as if it were the current one's.
 *
 * `scope` lists whatever the screen's data belongs to (`[familyId, childId]`).
 * `failedForScope` is true when the last load failed *and* the data on screen
 * was not loaded for the current scope — so a failed refresh of the same scope
 * keeps its (still correct) data, while a failed load after a switch says so.
 *
 * `loading` is true only until the first load settles; later loads refresh in
 * place, so a refocus does not flash the spinner over data already shown.
 *
 * When `enabled` is false (say, no child selected), `reload` settles `loading`
 * without calling `load` and without recording a scope or clearing a failure.
 *
 * `load` should read and set the screen's own state, and throw on failure.
 * Pass it through `useCallback`: `reload` changes whenever `load` does, and a
 * screen's `useFocusEffect` re-runs whenever `reload` changes. `onError`
 * receives the error (for the screen's console line and Alert); it is read
 * through a ref, so an inline arrow does not re-trigger the load.
 */
export function useScopedLoad({
  scope,
  enabled = true,
  load,
  onError,
}: {
  scope: readonly (string | null | undefined)[];
  enabled?: boolean;
  load: () => Promise<void>;
  onError?: (err: unknown) => void;
}) {
  const scopeKey = JSON.stringify(scope);
  const [loading, setLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  // `undefined` until a load succeeds: no scope's data is on screen yet.
  const [loadedScopeKey, setLoadedScopeKey] = useState<string | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reload = useCallback(async () => {
    if (!enabled) {
      hasLoadedRef.current = true;
      setLoading(false);
      return;
    }

    // The scope this load reads for, captured now: the store may move on
    // before the read resolves, and the data set is this scope's, not that one's.
    const startedFor = scopeKey;
    if (!hasLoadedRef.current) setLoading(true);
    try {
      await load();
      setLoadedScopeKey(startedFor);
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      onErrorRef.current?.(err);
    } finally {
      hasLoadedRef.current = true;
      setLoading(false);
    }
  }, [enabled, scopeKey, load]);

  return {
    loading,
    failedForScope: loadFailed && loadedScopeKey !== scopeKey,
    reload,
  };
}
