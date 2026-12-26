"""Capture screenshots of dist pages for UX/design handoffs.

Serves dist locally, opens the given routes in Chromium and saves desktop and
mobile screenshots plus a compact index.json with overflow/runtime notes.
No user files are read and nothing leaves the machine.

Usage:
  python scripts/capture-shots.py --routes root szhat-foto/ en/
  python scripts/capture-shots.py --out design/shots/ux-audit --routes root --full

Routes are passed without a leading slash so Git Bash on Windows does not
rewrite them into filesystem paths. Use "root" or "index" for the home page.
"""
from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import threading

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

VIEWPORTS = [
    ("desktop", {"width": 1440, "height": 900}, False),
    ("mobile", {"width": 390, "height": 844}, True),
]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def normalize_route(route):
    value = route.strip()
    if value in ("", "/", "root", "index", "home"):
        return "/"
    if value.startswith("/"):
        value = value[1:]
    if not value.endswith("/"):
        value += "/"
    return "/" + value


def route_stem(route):
    stem = route.strip("/").replace("/", "__")
    return stem or "root"


def parse_args():
    parser = ArgumentParser(description="Capture desktop/mobile screenshots of dist pages.")
    parser.add_argument(
        "--out",
        default="design/shots",
        help="Output directory (relative to the project root or absolute). Default: design/shots",
    )
    parser.add_argument(
        "--routes",
        nargs="+",
        default=["root"],
        help="Routes without a leading slash, for example: root szhat-foto/ en/",
    )
    parser.add_argument(
        "--full",
        action="store_true",
        help="Capture the full page instead of the visible viewport.",
    )
    return parser.parse_args()


def main():
    args = parse_args()
    out_dir = Path(args.out)
    if not out_dir.is_absolute():
        out_dir = ROOT / out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    for raw in args.routes:
        if ":\\" in raw or ":/" in raw or "Program Files" in raw:
            raise SystemExit(
                f"Похоже, Git Bash превратил маршрут {raw!r} в путь. "
                "Передавай маршруты без ведущего слэша: root szhat-foto/ en/"
            )
    routes = [normalize_route(r) for r in args.routes]

    handler = partial(QuietHandler, directory=str(DIST))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    index = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome")
            try:
                for label, viewport, touch in VIEWPORTS:
                    context = browser.new_context(
                        locale="ru-RU", viewport=viewport, has_touch=touch
                    )
                    for route in routes:
                        page = context.new_page()
                        errors = []
                        page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
                        page.on(
                            "response",
                            lambda r: errors.append(f"http {r.status}: {r.url}")
                            if r.status >= 400
                            else None,
                        )
                        response = page.goto(origin + route, wait_until="load")
                        page.wait_for_timeout(250)
                        status = response.status if response else None
                        shot = out_dir / f"{label}_{route_stem(route)}.png"
                        page.screenshot(path=str(shot), full_page=args.full)
                        metrics = page.evaluate(
                            """() => ({
                              height: document.documentElement.scrollHeight,
                              scrollWidth: document.documentElement.scrollWidth,
                              overflow: document.documentElement.scrollWidth > innerWidth + 1,
                            })"""
                        )
                        index.append(
                            {
                                "route": route,
                                "viewport": label,
                                "status": status,
                                "screenshot": str(shot.relative_to(ROOT))
                                if shot.is_relative_to(ROOT)
                                else str(shot),
                                "errors": errors,
                                **metrics,
                            }
                        )
                        print(f"{label} {route} -> {shot}", flush=True)
                        page.close()
                    context.close()
            finally:
                browser.close()
    finally:
        server.shutdown()

    (out_dir / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    problems = [item for item in index if item["errors"] or item["overflow"] or (item["status"] or 200) >= 400]
    print(f"\n{len(index)} screenshots in {out_dir}")
    if problems:
        print(f"{len(problems)} page/viewport pairs with notes (see index.json):")
        for item in problems:
            notes = list(item["errors"])
            if item["overflow"]:
                notes.append("horizontal overflow")
            print(f"  {item['viewport']} {item['route']}: {'; '.join(notes)}")


if __name__ == "__main__":
    main()
