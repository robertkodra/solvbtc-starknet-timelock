// Imported first by mirror.ts, before config.ts, and by nothing else. It marks the run as the one
// that creates the mock, so config.ts doesn't require the MIRROR_* addresses (it leaves them
// empty; mirror.ts doesn't import them).
(globalThis as Record<symbol, unknown>)[Symbol.for("solv.buildingMirror")] = true;
