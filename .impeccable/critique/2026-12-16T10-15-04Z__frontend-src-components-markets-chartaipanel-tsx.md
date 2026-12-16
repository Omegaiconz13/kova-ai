---
target: Chart AI Copilot panel (/charts)
total_score: 23
max_score: 40
na_heuristics: 
p0_count: 0
p1_count: 3
target_identity: "file:/home/omega/Projects/kova-ai/frontend/src/components/markets/ChartAiPanel.tsx"
target_fingerprint: "sha256:51caf73214e933d3992f5ef83a61aaa099615b164c54b903d389f1160d04277a"
target_path: /home/omega/Projects/kova-ai/frontend/src/components/markets/ChartAiPanel.tsx
timestamp: 2026-12-16T10-15-04Z
slug: frontend-src-components-markets-chartaipanel-tsx
closed: true
---
# Impeccable Critique — Chart AI Copilot panel

Target: `frontend/src/components/markets/ChartAiPanel.tsx` (live surface: `/charts`, AI Copilot side panel)
Mode: Operate

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|-------|-----------|
| 1 | Visibility of System Status | 3 | Streamed steps, step status and drawing count communicate progress; count lags up to 450 ms due to polling. |
| 2 | Match System / Real World | 3 | Trader-native terms (BOS, CHoCH, FVG, EMA/RSI) with price and date per level; "Chat Mode" implies modes that do not exist. |
| 3 | User Control and Freedom | 2 | Drawing undo/redo exists, but "Clear chat" wipes drawing undo history; no cancel for a running request; template popover has no Esc or outside-click close. |
| 4 | Consistency and Standards | 2 | Two undo/redo pairs on one screen with different scopes; off-palette success green (#22C55E); "AI Copilot" header followed by a second "Chat Mode" header. |
| 5 | Error Prevention | 2 | Image type/size checks and disabled Send prevent some errors; "Clear chat" and saved-template delete have no confirmation or recovery. |
| 6 | Recognition Rather Than Recall | 3 | Example prompts, template descriptions, market pill and drawing count are visible; icon-only controls rely on hover tooltips. |
| 7 | Flexibility and Efficiency | 2 | Enter sends, Shift+Enter adds a line, templates shorten common tasks; no Ctrl/Cmd+Z, no cancel, one global thread across markets. |
| 8 | Aesthetic and Minimalist Design | 2 | Coherent dark palette but over-compressed: 15 of 16 text nodes are under 12 px, double header chrome, 10 px safety footer. |
| 9 | Error Recovery | 2 | Failures appear inline in the assistant bubble with the failed step marked; no Retry action, draft is cleared on send, error copy is generic. |
| 10 | Help and Documentation | 2 | Good empty state with 4 examples; jargon (BOS, CHoCH, FVG, EMA/RSI) appears in suggestions before any explanation. |
| **Total** | | **23/40** | **Acceptable — significant improvements needed** |

## Design Specificity Verdict

**LLM assessment**: Partly authored for Kova AI. The reply content is domain-native: each drawing is listed with a price and UTC date, structure terms are explained, and the no-order promise is present. The shell is category-interchangeable: a dark chat rail with chips, bubbles, and a composer that could belong to any AI chat product. It does not borrow the chart's own drawing or measurement language. "Chat Mode", the off-palette green success state, and the 10–12 px type scale that differs from the chart chrome read as a bolted-on widget.

**Deterministic scan**: CLI `impeccable detect --json frontend/src/components/markets/ChartAiPanel.tsx` returned exit 0 with `[]` (the detector does not parse TSX; this React surface has no markup file). Browser overlay on `/charts` at 1440×1000 with the panel open found 11 anti-patterns. Panel-specific: `undersized-ui-text` 10 px on the market pill ("BTCUSDT · 1h"), the "0 drawings" count, and the "Try asking" label; `tiny-text` 11.5 px body copy and 10 px footer text; `low-contrast` #6e6e76 on #0b0b0d 3.9:1, placeholder "Ask about BTCUSDT…" #6e6e76 on #141418 3.6:1, #6e6e76 on #0d0d10 3.8:1, and #5e5e66 on #0d0d10 3.0:1 ("Verify levels before trading."). False positives / out of scope: chart watermark "BTCUSDT · 1h" reported at 1.1:1 (decorative), timeframe chips "1h" on the chart tab strip (outside the panel), and the `overused-font` banner for Inter (app-wide font). No browser console errors.

## Overall Impression

The flow is right: ask or pick a template, watch four honest steps, get drawings plus a checkable list of levels. The panel then undercuts itself with a cramped 10–12 px type scale that makes trading levels and the safety disclaimer the hardest text to read, no entry point on phones, and destructive actions that quietly discard undo history.

## What's Working

1. **Step feedback that mirrors the job**: "Read chart context → Read chart candles → Create drawings → Chart updated" shows pending/active/done/failed states, with "Working on the chart…" while a reply is pending.
2. **Verifiable replies**: deterministic level lines with price and UTC date/time (e.g. "BOS Down at 46,462.8 (Dec 14, 09:00 PM)") and plain explanations of BOS, CHoCH and FVG.
3. **Low-friction starts**: four concrete example prompts, six templates with one-line descriptions, and an always-visible market pill and drawing count.

## Priority Issues

1. **[P1] Tiny, low-contrast text everywhere, including the safety disclaimer**
   - What: 15 of 16 text nodes in the empty panel are below 12 px (10, 10.5, 11, 11.5 px). "Drawings only. AI never places orders." is 10 px at 3.8:1; "Verify levels before trading." is 10 px at 3.0:1; the placeholder is 3.6:1; "Try asking" is 10 px at 3.9:1. The 8-line level reply is 11.5 px.
   - Why it matters: these are the numbers and warnings a trader must read correctly. Low vision and laptop scaling make them fail.
   - Fix: body copy 13–14 px, metadata/templates minimum 11–12 px, muted text at 4.5:1 or better (#9A9AA3 passes), disclaimer at body size in #C9C9D1 or similar; remove the 10/10.5 px tier.
   - Suggested command: `$impeccable typeset`

2. **[P1] The AI Copilot cannot be opened on mobile**
   - What: at 390×844 the only `[data-action-id="kova.ai"]` trigger is a 0×0 box inside the hidden `.vela-widget-topbar`. The bottom toolbar exposes Symbol search, Timeframe, Indicators, Drawings, More and Chart settings; the More and Drawings sheets contain no AI Copilot item.
   - Why it matters: phone users have no path to the feature.
   - Fix: add a visible mobile entry (bottom toolbar or overflow sheet item) that opens the Copilot as a full-height sheet; verify layout at 390 px and below.
   - Suggested command: `$impeccable adapt`

3. **[P1] Destructive actions are unguarded and "Clear chat" hides a side effect**
   - What: `clearChat` calls `setHistory({ past: [], future: [] })`, so clearing the conversation also removes the Undo/Redo history for chart drawings. Deleting a saved template is immediate with no confirm or undo.
   - Why it matters: users lose the ability to undo chart changes without warning, and an accidental click destroys saved setups.
   - Fix: keep drawing history when clearing chat (or state clearly that history is reset and confirm); add confirm or undo for template delete; disable Clear chat when there is nothing to clear.
   - Suggested command: `$impeccable harden`

4. **[P2] One global chat thread across all markets, with no per-message market tag**
   - What: messages persist under a single key (`kova_chart_ai_chat_v1`); after switching from BTCUSDT to EURUSD, old replies listing BTCUSDT prices stay in the panel with no symbol label on the message. Only the header pill changes.
   - Why it matters: a trader can read levels for one instrument while looking at another.
   - Fix: stamp every assistant reply with symbol and timeframe, and/or scope the thread per market; warn when applying a saved setup built elsewhere.
   - Suggested command: `$impeccable clarify`

5. **[P2] Two undo systems on one screen, and no keyboard shortcut**
   - What: the chart toolbar has its own undo/redo arrows; the panel keeps a separate snapshot stack polled every 450 ms. Manual drawing edits or chart-toolbar undo do not create panel history, and panel undo restores the whole drawing document. Undo/Redo/Save are 28×28 px icon buttons with no Ctrl/Cmd+Z binding.
   - Why it matters: users cannot predict which undo fires, and keyboard users lose standard accelerators.
   - Fix: route panel undo/redo through the workspace history (or scope chart toolbar undo to match), add Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z with `aria-keyshortcuts`, and use ≥32–36 px targets.
   - Suggested command: `$impeccable harden`

## Persona Red Flags

**Alex (Power User)**: No Ctrl/Cmd+Z inside the panel; no way to cancel a running AI request; drawing count lags behind the chart; "Clear chat" destroys drawing undo; templates menu needs scrolling once saved setups accumulate.

**Sam (Accessibility)**: 10 px functional labels and 3.0–3.9:1 muted text; 28 px icon targets (Undo, Redo, Save, Attach, Capture) with no visible `focus-visible` ring; the template popover has no Esc or outside-click close; `aria-live="polite"` wraps the whole message list and re-announces step changes.

**Casey (Mobile)**: No visible way to open the Copilot at 390×844; More and Drawings sheets have no AI entry; icon-only attach/capture controls have no touch-friendly labels.

**Jordan (First-Timer)**: Suggestion chips use BOS, CHoCH, FVG, EMA and RSI with no explanation before the first send; "Chat Mode" suggests another mode exists; icon-only toolbar requires hover tooltips; "Apply rules" on saved setups is unexplained.

## Minor Observations

- The panel shows two stacked headers: the Vela dock title "AI Copilot" and the panel's own "Chat Mode" row, using about 75 px of a 345 px rail.
- Success green #22C55E for completed steps is outside the Kova palette and competes with bullish candle semantics; the cyan accent already marks active state.
- The templates popover covers the suggestion list; it closes only via the X, the toggle button, or choosing an item.
- Failed requests have no Retry button and the draft is cleared at send; the error bubble shows the message and marks the failed step.
- On the chart, "BOS Down" and "Bear FVG" labels sit on top of candles and wicks, and FVG boxes are thin outlines that nearly vanish against wicks.
- "0 drawings" stays singular/plural correct, but a "0 drawings" state next to a filled chat gives no cue that drawings were removed.

## Questions to Consider

- What if each reply were scoped to its market tab, so the thread always matches the chart in front of the user?
- What if clicking a level line in the reply briefly highlighted that drawing on the chart?
- What if the "Chat Mode" chip were replaced by something useful, like the active template or a one-tap "Explain structure"?
