/**
 * Version 3 - Module C1 / Kitchen Phase 1 Batch 2 (KIT-014, KIT-015)
 * Centralized Audio Chime Manager & Order-ID Deduplication Tracker.
 * Respects browser autoplay restrictions, supports optional mute,
 * and prevents duplicate chimes on unrelated snapshots or initial load.
 */

export interface IncomingOrderAlertTracker {
  /**
   * Evaluates a snapshot of active orders and returns ONLY genuinely new `paid` order IDs
   * that have never been alerted before. Initial snapshot seeds known IDs without chiming.
   */
  collectNewPaidOrderIds: (orders: ReadonlyArray<{ id: string; status: string }>) => string[];
  reset: () => void;
}

export function createIncomingOrderAlertTracker(): IncomingOrderAlertTracker {
  let initialized = false;
  const seenOrderIds = new Set<string>();

  return {
    collectNewPaidOrderIds(orders) {
      const paidIds = orders
        .filter((order) => order.status === "paid" && typeof order.id === "string" && order.id.length > 0)
        .map((order) => order.id);

      if (!initialized) {
        initialized = true;
        for (const id of paidIds) {
          seenOrderIds.add(id);
        }
        return [];
      }

      const newlyArrived: string[] = [];
      for (const id of paidIds) {
        if (!seenOrderIds.has(id)) {
          seenOrderIds.add(id);
          newlyArrived.push(id);
        }
      }
      return newlyArrived;
    },
    reset() {
      initialized = false;
      seenOrderIds.clear();
    },
  };
}

class AudioChimeManager {
  private audioContext: AudioContext | null = null;
  private isUnlocked = false;
  private isMuted = false;

  /**
   * Unlocks the Web Audio API context on explicit user interaction (touch/click).
   * Awaits AudioContext.resume() when suspended so first-tap unlock is reliable.
   */
  public async unlockAudioAsync(): Promise<boolean> {
    try {
      if (typeof window === "undefined") return false;
      if (!this.audioContext) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.audioContext = new AudioCtx();
        }
      }

      if (this.audioContext && this.audioContext.state === "suspended") {
        await this.audioContext.resume();
      }

      this.isUnlocked = this.audioContext?.state === "running";
      return this.isUnlocked;
    } catch {
      return false;
    }
  }

  /**
   * Backward-compatible synchronous helper that initiates unlock/resume.
   */
  public unlockAudio(): boolean {
    try {
      if (typeof window === "undefined") return false;
      if (!this.audioContext) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.audioContext = new AudioCtx();
        }
      }

      if (this.audioContext && this.audioContext.state === "suspended") {
        void this.audioContext.resume();
      }

      this.isUnlocked = this.audioContext?.state === "running";
      return this.isUnlocked;
    } catch {
      return false;
    }
  }

  /**
   * Returns true if audio context is unlocked and ready to play.
   */
  public getIsUnlocked(): boolean {
    if (!this.audioContext) return false;
    return this.audioContext.state === "running";
  }

  public setMuted(muted: boolean): void {
    this.isMuted = Boolean(muted);
  }

  public getIsMuted(): boolean {
    return this.isMuted;
  }

  /**
   * Plays a 3-beep alert chime sequence for new incoming orders.
   * Respects mute setting and browser autoplay state (never throws).
   */
  public playIncomingOrderChime(repeats: number = 3): boolean {
    try {
      if (this.isMuted) {
        return false;
      }

      if (!this.audioContext || this.audioContext.state !== "running") {
        return false;
      }

      const ctx = this.audioContext;
      const now = ctx.currentTime;

      for (let i = 0; i < repeats; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.connect(gain);
        gain.connect(ctx.destination);

        // 880Hz (A5) clear chime tone
        osc.frequency.value = 880;
        osc.type = "sine";

        const startTime = now + i * 0.18;
        gain.gain.setValueAtTime(0.3, startTime);
        gain.gain.exponentialRampToValueAtTime(0.01, startTime + 0.14);

        osc.start(startTime);
        osc.stop(startTime + 0.14);
      }
      return true;
    } catch {
      return false;
    }
  }
}

export const chimeManager = new AudioChimeManager();
