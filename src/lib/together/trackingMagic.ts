// ============================================================
// /together — Batch 3 Tracking Magic Helpers & Static Trivia
// Zero LLM calls, zero paid APIs, zero extra Firestore writes.
// ============================================================

export const MAX_SURPRISE_NOTE_LENGTH = 200;
export const PARTNER_SHARE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours bounded expiry

export const SURPRISE_NOTE_PRESETS: ReadonlyArray<string> = [
  "Khana aa raha hai — bas tumhari smile aur chahiye! ❤️",
  "Aaj treat meri taraf se, kal chai tumhari taraf se! ☕✨",
  "Bhookh + tumhara mood = fixed in 30 minutes! 🍽️",
  "Special delivery for my favorite person. Enjoy hot & fresh! 🎁",
];

export interface CoupleTriviaCard {
  id: string;
  question: string;
  options: [string, string];
  funFact: string;
}

export const COUPLE_TRIVIA_CARDS: ReadonlyArray<CoupleTriviaCard> = [
  {
    id: "triv-1",
    question: "Pehli bite hamesha kaun leta hai jab garma-garam khana aata hai?",
    options: ["Main (Quality Control!)", "Partner (Fastest Hands)"],
    funFact: "Fun fact: Jo sabse pehle taste karta hai, wahi dessert ka last bite bhi maangta hai!",
  },
  {
    id: "triv-2",
    question: "Agar dono ko alag dish chahiye ho toh aakhir mein kya hota hai?",
    options: ["Dono share karte hain", "Dono order kar lete hain"],
    funFact: "Sharing food doubles the taste — aur plate saaf hone ki speed bhi!",
  },
  {
    id: "triv-3",
    question: "Extra spicy khane ke baad sabse pehle paani kaun dhoondhta hai?",
    options: ["Main 😅", "Partner 🌶️"],
    funFact: "Pro tip: Meetha / lassi spice ko paani se zyada jaldi shaant karta hai.",
  },
  {
    id: "triv-4",
    question: "Aaj ke meal ke baad perfect combo kya hai?",
    options: ["Movie + Dessert 🍨", "Long Walk + Chai ☕"],
    funFact: "Accha khana + acchi company = best low-budget date plan!",
  },
  {
    id: "triv-5",
    question: "Order aane se pehle sabse zyada baar tracking kaun refresh karta hai?",
    options: ["Hamesha Main 👀", "Pakka Partner 📱"],
    funFact: "Ab safe partner tracking link se dono bina PIN ya address share kiye status dekh sakte hain.",
  },
];

export function sanitizeSurpriseNote(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "surpriseNote must be a string." };
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return { ok: true, value: null };
  }
  if (cleaned.length > MAX_SURPRISE_NOTE_LENGTH) {
    return {
      ok: false,
      error: `Digital Surprise Note must be at most ${MAX_SURPRISE_NOTE_LENGTH} characters.`,
    };
  }
  return { ok: true, value: cleaned };
}

export type PublicPartnerOrderStatus =
  | "pending_payment"
  | "payment_failed"
  | "paid"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "refunded";

export function projectPublicPartnerStatus(rawStatus: unknown): {
  status: PublicPartnerOrderStatus;
  statusLabel: string;
} {
  switch (rawStatus) {
    case "pending_payment":
      return { status: "pending_payment", statusLabel: "Awaiting payment confirmation" };
    case "payment_failed":
      return { status: "payment_failed", statusLabel: "Payment pending retry" };
    case "paid":
      return { status: "paid", statusLabel: "Order confirmed at kitchen" };
    case "preparing":
      return { status: "preparing", statusLabel: "Being freshly prepared" };
    case "ready":
      return { status: "ready", statusLabel: "Packed and ready for pickup" };
    case "out_for_delivery":
      return { status: "out_for_delivery", statusLabel: "On the way!" };
    case "delivered":
      return { status: "delivered", statusLabel: "Delivered — enjoy your meal!" };
    case "cancelled":
      return { status: "cancelled", statusLabel: "Order cancelled" };
    case "refunded":
      return { status: "refunded", statusLabel: "Order refunded" };
    default:
      return { status: "preparing", statusLabel: "Order in progress" };
  }
}

export function parsePartnerTrackToken(
  rawToken: unknown
): { orderId: string; secret: string } | null {
  if (typeof rawToken !== "string") return null;
  const trimmed = rawToken.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf(".")) return null;

  const orderId = trimmed.slice(0, dotIdx);
  const secret = trimmed.slice(dotIdx + 1);

  if (!/^[A-Za-z0-9_-]{6,128}$/.test(orderId)) return null;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return null;

  return { orderId, secret };
}
