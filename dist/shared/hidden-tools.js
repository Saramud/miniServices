/**
 * Tools the user hid from the catalog. The list is shared by the Russian and
 * English catalog and lives only in this browser. Clean site data removes it.
 */

export const HIDDEN_TOOLS_KEY = 'miniServices.hiddenTools.v1';

export function parseHiddenToolIds(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id) => typeof id === 'string' && id.length > 0))];
  } catch {
    return [];
  }
}

export function readHiddenToolIds() {
  try {
    return parseHiddenToolIds(globalThis.localStorage?.getItem(HIDDEN_TOOLS_KEY));
  } catch {
    return [];
  }
}

export function writeHiddenToolIds(ids) {
  const clean = parseHiddenToolIds(JSON.stringify([...new Set(ids || [])]));
  try {
    globalThis.localStorage?.setItem(HIDDEN_TOOLS_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

/** Keeps several tabs of the catalog in sync. */
export function onHiddenToolIdsChange(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = (event) => {
    if (event.key === HIDDEN_TOOLS_KEY) callback(readHiddenToolIds());
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
