# Review Fixes Implementation Plan (2026-12-29)

**Goal:** Fix Critical/Important (and practical Minor) findings from the 2026-12-29 full review: chat sync in auto-record, auto chat placement, startup/download resilience, and smaller UX/cleanup issues.

**Spec:** docs/superpowers/specs/2026-12-24-auto-record-design.md (auto-record) plus review report in session.

## Order & Commits (each extension commit bumps src/manifest.json by 0.0.1 and rebuilds dist)

1. **Chat sync core (C1, C2, S1, S3, S5)** — 1.1.12
   - `ChatSyncQueue` stores absolute server/wall timestamps, bounds pending separately (4000) and drops newest on saturation instead of freezing.
   - `ChatSyncClock` maps media↔wall from hls.js `playingDate`, extrapolates across PDT gaps, falls back to `hls.latency` only before any anchor; no MAX_DELAY estimator switching.
   - Parse Twitch IRC `tmi-sent-ts` into `ChatMessage.sentAt`; enqueue by sent time.
   - Final `drawTick`/chat release before stopping recorder at stream end.
   - Tests: `syncQueue.test.ts`, `irc.test.ts`, `offscreen.test.ts`.
2. **IRC resilience & HLS lifecycle (S2, S4, S6, S7, M3)** — 1.1.13
   - IRC reconnect on close/error/RECONNECT with backoff, JOIN resubscribe.
   - Connect IRC earlier (before recorder start), allow pending enqueue during startup; hls.js `liveSyncDuration: 6`.
   - Playback-stall watchdog (currentTime progress) in HLS draw tick; reset end tracker/placement at recording start.
   - End reason (`ended`/`error`) propagated; auto-record clears recordedLive + 60s retry on error/stall/fatal.
3. **Auto placement fixes (P1-P4)** — 1.1.14
   - Reset PlacementPicker/warmup/motion sampling at recording start.
   - Strict improvement check (no zero-score oscillation).
   - Discard stale first sample; time-based heatmap decay; clear sampling on readyState gaps.
   - Corner regions account for panel marginBottom.
   - Tests: `placement.test.ts`, `offscreen.test.ts`.
4. **Startup & download resilience (B1, B2, B3)** — 1.1.15
   - Timeouts/AbortController for 7TV/badges/cosmetics fetches, audioCtx.resume, overall start timeout; cancel starting sessions on OFFSCREEN_STOP; send CHAT_STOP on failed tab start.
   - Download start watchdog (15s → SAVE_FAILED).
5. **Minor cleanup (M1, M2, docs)** — 1.1.16
   - Popup auto-record queue uses current UI checkbox state and does not overwrite focused input.
   - Bound cosmetics caches/queue; do not cache transient failures.
   - README/spec notes updated where stale.
