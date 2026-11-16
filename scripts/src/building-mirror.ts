// Imported first by sepolia-mirror.ts, before config.ts, and by nothing else. It marks the run as
// the one that creates the Sepolia mirror, so config.ts doesn't require the MIRROR_* addresses
// (it leaves them empty; sepolia-mirror doesn't import them).
(globalThis as Record<symbol, unknown>)[Symbol.for("solv.buildingMirror")] = true;
