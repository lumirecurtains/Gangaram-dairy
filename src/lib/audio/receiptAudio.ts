// ============================================================
// Web Audio API Synthesized Thermal Print & Paper Tear Sounds
// Zero MP3 asset downloads, strictly gesture-triggered,
// reuses one singleton AudioContext, safe in SSR / jsdom.
// ============================================================

const RECEIPT_SOUND_MUTE_KEY = "gangaram_receipt_sound_muted";

let sharedAudioCtx: AudioContext | null = null;
let sharedNoiseBuffer: AudioBuffer | null = null;

export function readReceiptSoundMuted(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    return store?.getItem(RECEIPT_SOUND_MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeReceiptSoundMuted(
  muted: boolean,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    store?.setItem(RECEIPT_SOUND_MUTE_KEY, muted ? "1" : "0");
  } catch {
    // Ignore storage errors in private browsing
  }
}

function acquireAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!sharedAudioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function getWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (sharedNoiseBuffer && sharedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return sharedNoiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 0.35);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  // Deterministic PRNG so audio generation is pure & predictable
  let seed = 0x9e3779b9;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    channel[i] = (seed / 0xffffffff) * 2 - 1;
  }
  sharedNoiseBuffer = buffer;
  return buffer;
}

/**
 * Crisp 160ms thermal printer feed chirp — call only inside a user gesture handler.
 */
export function playReceiptPrintSound(options?: { muted?: boolean; reducedMotion?: boolean }): boolean {
  if (options?.muted || options?.reducedMotion) return false;
  const ctx = acquireAudioContext();
  if (!ctx) return false;

  try {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = getWhiteNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(3400, now + 0.14);
    filter.Q.value = 3.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.075, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now);
    src.stop(now + 0.17);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tactile 210ms serrated paper tear sound — call only inside a user gesture handler.
 */
export function playReceiptTearSound(options?: { muted?: boolean; reducedMotion?: boolean }): boolean {
  if (options?.muted || options?.reducedMotion) return false;
  const ctx = acquireAudioContext();
  if (!ctx) return false;

  try {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = getWhiteNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1750, now);
    filter.frequency.exponentialRampToValueAtTime(4200, now + 0.16);
    filter.Q.value = 1.8;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.03);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.21);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now);
    src.stop(now + 0.22);

    // Subtle crisp paper snap thump at end of tear
    const snap = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snap.type = "triangle";
    snap.frequency.setValueAtTime(190, now + 0.14);
    snap.frequency.exponentialRampToValueAtTime(75, now + 0.22);
    snapGain.gain.setValueAtTime(0.001, now + 0.14);
    snapGain.gain.linearRampToValueAtTime(0.08, now + 0.155);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    snap.connect(snapGain);
    snapGain.connect(ctx.destination);
    snap.start(now + 0.14);
    snap.stop(now + 0.23);

    return true;
  } catch {
    return false;
  }
}
