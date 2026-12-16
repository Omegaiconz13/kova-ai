---
target: Chart AI Copilot panel (/charts)
total_score: 28
max_score: 40
na_heuristics: 
p0_count: 0
p1_count: 0
target_identity: "file:/home/omega/Projects/kova-ai/frontend/src/components/markets/ChartAiPanel.tsx"
target_fingerprint: "sha256:058a2b8ab63c65cacb7b9ffde4f905f7a770459700b909b65a4f57c543daef78"
target_path: /home/omega/Projects/kova-ai/frontend/src/components/markets/ChartAiPanel.tsx
timestamp: 2026-12-16T11-03-34Z
slug: frontend-src-components-markets-chartaipanel-tsx
---
# Impeccable Critique — Chart AI Copilot panel (round 2)

⚠️ DEGRADED: single-context (no local sub-agent tool exposed in this session; only researcher-web is available and it cannot read local files or drive the browser)

Target: `frontend/src/components/markets/ChartAiPanel.tsx` (live surface: `/charts`, AI Copilot side panel)
Mode: Operate
Prior run: 2026-12-16T10-15-04Z (23/40, 3 P1, 2 P2). All 5 issues from that run were fixed before this pass: type/contrast, mobile entry, destructive actions, per-message market tags, unified undo with keyboard shortcuts.

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|-------|-----------|
| 1 | Visibility of System Status | 3 | Steps, Done/Working/Failed labels, drawing count and busy Send state read clearly; drawing count still polls at 450 ms. |
| 2 | Match System / Real World | 3 | Trader-native levels with price and UTC time, per-message market tags; "Chat Mode" still implies modes that do not exist (kept by request). |
| 3 | User Control and Freedom | 3 | Undo covers manual, toolbar and AI changes; Clear chat keeps history; popover closes on Esc/outside click; a running request still cannot be cancelled. |
| 4 | Consistency and Standards | 3 | One drawing history, one palette (cyan done state); two undo pairs remain on screen sharing one history; two stacked headers remain by request. |
| 5 | Error Prevention | 3 | Template delete asks to confirm; Clear chat keeps drawing history; a failed request still clears the draft with no retry. |
| 6 | Recognition Rather Than Recall | 3 | Examples, template descriptions, market pill, drawing count and per-message market tags; icon-only controls still depend on hover tooltips. |
| 7 | Flexibility and Efficiency | 3 | Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y work; no cancel; one global thread across markets. |
| 8 | Aesthetic and Minimalist Design | 3 | 12–13 px body and metadata, readable disclaimers, coherent palette; double header and a templates panel that cuts the last row at 48% height. |
| 9 | Error Recovery | 2 | Failed step and error text appear inline, but there is no Retry and the prompt is lost from the composer. |
| 10 | Help and Documentation | 2 | Good empty state with 4 examples; BOS/CHoCH/FVG/EMA/RSI still unexplained before first send; "Apply rules" is only explained in a hover title. |
| **Total** | | **28/40** | **Good — solid foundation, targeted fixes left** |

## Design Specificity Verdict

**LLM assessment**: The reply content is domain-native: levels carry price and UTC time, structure terms are explained, and the no-order promise is present. The shell is still a category-interchangeable dark chat rail, but it is now tuned to Kova's palette and type scale, and two small touches tie it to chart work: per-message symbol/timeframe tags and one undo history across manual, toolbar and AI edits. It still does not borrow the chart's own drawing or measurement language: level lines are plain text bullets with no link back to the drawing on the chart.

**Deterministic scan**: CLI `impeccable detect --json frontend/src/components/markets/ChartAiPanel.tsx` returned exit 0 with `[]` (the detector does not parse TSX). Browser overlay on `/charts` at 1440×1000 with the panel open found 9 anti-patterns, none in the panel: 2× `undersized-ui-text` (10 px "1h" on the chart tab strip), `low-contrast` watermark at 1.1:1 (decorative), 5× `low-contrast` #E50914 on #000000 at 4.4:1 in the chart OHLC/tab chrome, and the `overused-font` banner for Inter (app-wide). At 390×844 the overlay found 6 anti-patterns, none in the panel: the same 2× 10 px "1h", watermark and Inter, plus 2× `text-occlusion` where the Vela panel header covers the chart legend ("BTCUSDT" and "· BINANCE · 1h"): the sheet header sits opaque above the legend, so no clipped text is visible; treat this as expected layering, not a visible defect. Manual contrast checks inside the panel: #9A9AA3 on #0B0B0D 7.05:1, placeholder #8E8E95 on #141418 5.65:1, disclaimer #C9C9D1 on #0B0B0D 11.95:1, #9A9AA3 on #111114 6.75:1; disabled Send label #8E6A6D on #2A1416 3.66:1 (disabled control, exempt). Browser console errors: 0.

**Visual overlays**: Script injection was confirmed by preflight in a fresh headless Chromium tab (not in your visible browser), and the overlay ran in that page. The live-server was stopped after the scan with `--keep-inject`.

## Overall Impression

The panel now reads like part of the terminal: text is legible, contrast passes, the disclaimer is no longer the smallest thing on screen, phones get a bottom-bar entry, and destructive actions are guarded. The reply flow works end to end. The biggest remaining gap is control while a request is in flight, followed by touch target size on phones and a noisy screen-reader live region.

## What's Working

1. **Readable type and contrast**: panel text is now 11–13 px; measured muted text is 5.65:1 or better; the disclaimer is 12 px in #C9C9D1 / #9A9AA3.
2. **One undo history, visible and keyboard-driven**: Structure & FVG adds 8 drawings; Undo or Ctrl/Cmd+Z removes them, Redo or Ctrl/Cmd+Shift+Z brings them back, and Clear chat no longer drops that history.
3. **Mobile entry and safe destructive actions**: an AI sparkle sits in the bottom bar at 390×844 (48×44, stays tappable while the 365×652 panel is open, no horizontal overflow); saved-template delete asks "Delete this saved setup?" with Delete/Keep; the templates popover closes on Esc and outside click.

## Priority Issues

1. **[P2] A running request cannot be cancelled**
   - What: while the AI call is in flight, templates, undo/redo, save, clear chat and Send are disabled, Attach and Capture stay enabled, and no button cancels the request (busy state checked at 1440×1000).
   - Why it matters: if the model stalls, the user can only wait or reload the page.
   - Fix: add a Stop button in place of Send during busy state, pass an AbortController to the request, mark the active step as cancelled, and re-enable the panel.
   - Suggested command: `$impeccable harden`

2. **[P2] A failed request has no Retry and drops the draft**
   - What: with a 500 from `/api/charts/ai-draw`, the reply shows "Upstream model unavailable" and the failed step, but the textarea is empty and no button retries the prompt.
   - Why it matters: the user must retype the prompt after every transient failure; server error text can be technical.
   - Fix: keep the draft until a request succeeds (or restore it on error), add a Retry action on the failed reply that re-sends the same prompt and options, and map errors to plain copy.
   - Suggested command: `$impeccable harden`

3. **[P2] Mobile icon buttons stay 32×32 px**
   - What: at 390×844, Undo, Redo, Save, Attach and Capture are 32×32 px and Send is 76×32 px; the five icon buttons sit in rows with 4 px gaps.
   - Why it matters: thumbs miss 32 px targets, and Undo sits next to Redo.
   - Fix: on coarse pointers and narrow widths, raise interactive controls to at least 44 px (or 40 px with more spacing), e.g. 44 px rows in the footer and composer on mobile.
   - Suggested command: `$impeccable adapt`

4. **[P2] The live region re-announces the whole transcript**
   - What: `aria-live="polite"` is on the scroll container that holds every message, so each step status change can re-announce all visible messages and steps.
   - Why it matters: screen-reader users hear repeated content during a 4-step run.
   - Fix: move `aria-live="polite"` to a small status element that announces only the current step or the final reply; remove it from the message list.
   - Suggested command: `$impeccable audit`

5. **[P3] The templates panel hard-cuts the list and covers the suggestions**
   - What: the popover has `max-h-[48%]` and scrolls; at 1440×1000 the sixth built-in template is cut mid-row, and the popover covers the suggestion cards and the empty-state card while open.
   - Why it matters: the last option looks truncated rather than scrollable, and first-time users lose the starting examples while browsing templates.
   - Fix: show the list as a sheet or full-height view, or add a fade/scroll affordance and a visible count; keep the empty-state card visible when the panel is short.
   - Suggested command: `$impeccable layout`

## Persona Red Flags

**Alex (Power User)**: Ctrl/Cmd+Z works and Clear chat keeps history; still no Cancel on a slow request, no Retry after failure, and the draft is lost. The thread is still global across markets, though each message now has a market tag.

**Sam (Accessibility)**: text sizes and contrast now pass and the templates popover closes on Esc. Remaining: the `aria-live="polite"` transcript re-announces everything on each step change; mobile icon targets are 32 px; the templates popover does not move focus into itself when opened.

**Casey (Mobile)**: the AI sparkle in the bottom bar opens the panel and stays tappable; the panel fits 365×652 with no overflow. Remaining: Undo, Redo, Save, Attach and Capture are 32×32 px; the sheet's opaque header covers the chart legend behind it (expected layering, no clipped text).

## Minor Observations

- The two stacked headers ("AI Copilot" dock title and the "Chat Mode" row) still take about 75 px of the 345 px rail; kept by request.
- Every message repeats the market tag "BTCUSDT · 1h" below the header pill; correct for mixed threads but slightly noisy in a single-market thread.
- Disabled Undo/Redo are #4A4A52 on #0B0B0D (about 2.2:1); disabled controls are exempt, but they nearly disappear on the dark bar.
- On the chart, generated "BOS Down" and "Bear FVG" labels collide with each other and with candles where structure points cluster (outside the panel file; seen in the reply screenshot).
- The templates popover title repeats the button label ("Drawing templates" directly above the same text on the button).
- "Chat Mode" still suggests another mode exists; kept by request, but a tooltip or a real second mode would resolve it.

## Questions to Consider

- What if each level line in a reply were clickable and briefly highlighted its drawing on the chart?
- What if the "Chat Mode" chip showed the active template or offered a one-tap "Explain structure"?
- What if a failed run kept the prompt in the composer so Enter retried it?
