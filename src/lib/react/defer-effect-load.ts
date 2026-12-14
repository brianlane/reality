/**
 * Schedule a data load on a microtask from an effect.
 *
 * `react-hooks/set-state-in-effect` (eslint-plugin-react-hooks, turned on by
 * eslint-config-next 16.5) rejects calling a loader that uses setState
 * directly from an effect. That setState runs on the effect's own turn and
 * forces a second render before the effect finishes. A microtask still runs
 * in the same turn as `await act()`, so existing tests observe the fetch,
 * and the setState is no longer synchronous inside the effect.
 */
export function deferEffectLoad(load: () => void): () => void {
  let cancelled = false;
  void Promise.resolve().then(() => {
    if (!cancelled) load();
  });
  return () => {
    cancelled = true;
  };
}
