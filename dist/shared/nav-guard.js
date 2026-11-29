/*
 * Tool modules can finish downloading after nav.js has moved to another view.
 * They receive their page key and navigation run in the script URL. Bind only
 * when both still describe the visible document; a late response from an
 * older run must stay inert so it cannot double-bind a restored page.
 */
export function isActiveView(moduleUrl) {
  const url = new URL(moduleUrl);
  const key = url.searchParams.get('miniNav');
  if (!key) return true;
  if (location.pathname + location.search !== key) return false;

  const run = url.searchParams.get('miniNavRun');
  return !run || window.__miniServicesNavRun === run;
}
