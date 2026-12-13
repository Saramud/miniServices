"""Stage 5 audit: every RU/EN page at desktop and 320/390 mobile.

Checks the acceptance criteria that can be verified mechanically without a
real device: no horizontal overflow, one H1, no broken images, no empty
visible panels/cards, no nested cards, no empty headings, no duplicated
primary actions, no uncaught page errors and no 4xx/5xx responses.
Also captures full-page screenshots for a visual pass.
"""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import threading

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parent.parent / "dist"
OUT = Path(__file__).resolve().parent.parent / "design-plans" / "ux-stage5" / "audit"

ROUTES = [p.relative_to(DIST).as_posix()[:-len("index.html")] for p in DIST.rglob("index.html")]
ROUTES = ["/" + r if not r.startswith("en/") else "/" + r for r in ROUTES]
ROUTES = sorted(set(r if r.endswith("/") else r + "/" for r in ROUTES))

VIEWPORTS = [
    ("desktop", {"width": 1280, "height": 900}, False),
    ("mobile", {"width": 390, "height": 844}, True),
    ("small", {"width": 320, "height": 740}, True),
]

AUDIT_JS = r"""
() => {
  const issues = [];
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const label = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = el.className && typeof el.className === 'string'
      ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return el.tagName.toLowerCase() + id + cls;
  };
  const hasContent = (el) => {
    if (el.textContent.trim()) return true;
    return !!el.querySelector('img,svg,canvas,video,audio,input,select,textarea,button,a[href]');
  };

  // Horizontal overflow: page and individual wide elements.
  if (document.documentElement.scrollWidth > innerWidth + 1) {
    issues.push({ kind: 'page-overflow', detail: document.documentElement.scrollWidth + ' > ' + innerWidth });
  }
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 && r.width <= innerWidth * 2) {
      const s = getComputedStyle(el);
      if (s.position === 'fixed' || s.position === 'absolute') continue;
      issues.push({ kind: 'element-overflow', target: label(el), detail: Math.round(r.right) + ' > ' + innerWidth });
    }
  }

  // Empty visible shells: panels, cards, boxes, result areas, fieldsets.
  const shells = document.querySelectorAll(
    '.panel,.card,.box,.result-panel,.result-card,.tool-panel,.settings,.controls>section,.catalog-ai,.scenario-card'
  );
  for (const el of shells) {
    if (!visible(el)) continue;
    if (!hasContent(el)) issues.push({ kind: 'empty-shell', target: label(el) });
  }

  // Nested visual cards/panels (card inside card).
  for (const el of document.querySelectorAll('.panel,.card,.result-panel')) {
    if (!visible(el)) continue;
    const inner = [...el.querySelectorAll('.panel,.card,.result-panel')].filter(visible);
    if (inner.length) issues.push({ kind: 'nested-panel', target: label(el), detail: label(inner[0]) });
  }

  // Empty headings and headings with dangling punctuation.
  for (const el of document.querySelectorAll('h1,h2,h3,h4')) {
    if (!visible(el)) continue;
    const t = el.textContent.trim();
    if (!t) issues.push({ kind: 'empty-heading', target: label(el) });
    else if (/^[-—–:,.]+$/.test(t)) issues.push({ kind: 'dangling-heading', target: label(el), detail: t });
  }

  // One visible H1.
  const h1 = [...document.querySelectorAll('h1')].filter(visible);
  if (h1.length !== 1) issues.push({ kind: 'h1-count', detail: String(h1.length) });

  // Broken images and missing SVG symbols.
  for (const img of document.querySelectorAll('img')) {
    if (visible(img) && img.complete && img.naturalWidth === 0) {
      issues.push({ kind: 'broken-image', target: label(img), detail: img.getAttribute('src') || '' });
    }
  }

  // Duplicate visible button/link labels inside the main working area.
  const seen = new Map();
  for (const el of document.querySelectorAll('main button,main a.button,main .button')) {
    if (!visible(el)) continue;
    const t = el.textContent.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    seen.set(t, (seen.get(t) || 0) + 1);
  }
  for (const [t, n] of seen) {
    if (n > 1) issues.push({ kind: 'duplicate-action', detail: t + ' ×' + n });
  }

  // Stray decorative separators: very thin visible blocks with no content.
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 2 && r.width > innerWidth * 0.4) {
      const s = getComputedStyle(el);
      if (s.borderTopWidth === '0px' && s.borderBottomWidth === '0px' && s.backgroundImage === 'none') {
        issues.push({ kind: 'thin-block', target: label(el), detail: Math.round(r.width) + '×' + r.height });
      }
    }
  }

  return issues;
}
"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    handler = partial(SimpleHTTPRequestHandler, directory=str(DIST))
    report = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw, ExitStack() as cleanup:
            browser = pw.chromium.launch(channel="chrome")
            cleanup.callback(browser.close)
            for name, viewport, touch in VIEWPORTS:
                context = browser.new_context(locale='ru-RU', viewport=viewport, has_touch=touch)
                cleanup.callback(context.close)
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
                page.on("response", lambda r: errors.append(f"http {r.status}: {r.url}") if r.status >= 400 else None)
                for route in ROUTES:
                    errors.clear()
                    page.goto(origin + route, wait_until="load")
                    page.wait_for_timeout(250)
                    issues = page.evaluate(AUDIT_JS)
                    if errors:
                        issues.append({"kind": "runtime", "detail": "; ".join(errors)})
                    shot = OUT / f"{name}{route.replace('/', '_') or '_root'}.png"
                    page.screenshot(path=str(shot), full_page=True)
                    report.append({
                        "route": route,
                        "viewport": name,
                        "issues": issues,
                        "height": page.evaluate("document.documentElement.scrollHeight"),
                        "screenshot": str(shot.relative_to(DIST.parent)),
                    })
                    print(name, route, len(issues), flush=True)
                page.close()
    finally:
        server.shutdown()
    payload = OUT / "report.json"
    payload.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    bad = [r for r in report if r["issues"]]
    print(f"\n{len(report)} page/viewport combinations, {len(bad)} with issues")
    for r in bad:
        print(r["viewport"], r["route"])
        for issue in r["issues"]:
            print("  ", issue)


if __name__ == "__main__":
    main()
