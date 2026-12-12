# Real browser Translator evaluation

`evaluation-chrome-158.json` records a real, user-activated Chrome 158 Translator
run on the miniServices subtitle editor, observed on 12 December 2026.
It uses the actual browser API, not the doubles in browser_ai.py.
Source sentences are controlled original examples, dedicated to CC0.

Both EN→RU and RU→EN preserved Anna, the meeting at ten, 12 pages, 250 rubles,
and the instruction **not** to approve payment before checking the contract.
Downloaded VTT retained the cue IDs, timestamps and positioning settings.
This is a three-cue spot check in each direction, not a general translation
accuracy claim. The JSON preserves the actual wording for review.

The first successful preparation/run took about 171 seconds including the
browser-owned model setup. A later warm run took about 1.1 seconds EN→RU and
1.0 seconds RU→EN, measured using 1-second UI polling. These are local-host
observations on the development PC, not precise inference latency or a mobile
performance promise.

Reproduce explicitly with `python tests/browser_native_translation.py`.
The script may download Chrome-owned language packs and retains them in an
ignored test profile. It is intentionally excluded from ordinary CI.
It removes three Playwright-only defaults that disable background networking,
component updates and field-trial configuration; it enables no AI feature flags.
An initial run with those automation defaults timed out and is not counted as
translation quality evidence. Native Summarizer reported unavailable for EN/RU
even with normal component download behavior; its real output is unverified.
