import { useLocation, useSearchParams } from 'react-router-dom';

/**
 * Changes some ?query values in the page address. Each change starts from the address as it is
 * right now (not as of the last redraw), so quick changes one after another (typing a search,
 * then tapping a filter) all stick instead of the later one undoing the earlier.
 * A change that arrives after the person has already left the page (a search typed just before
 * tapping a contact) is dropped, so it can't pull them back to the list.
 */
export function useUpdateParams() {
  const [, setParams] = useSearchParams();
  const { pathname } = useLocation();
  return (changes: Record<string, string | null | undefined>) => {
    if (window.location.pathname !== pathname) return;
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === undefined || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
}
