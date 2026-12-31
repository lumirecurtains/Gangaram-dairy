export const NAV_STACK_STORAGE_KEY = "gangaram_nav_stack";
export const MAX_NAV_STACK_LENGTH = 20;

const IGNORED_ROUTE_PREFIXES = ["/login", "/api"];

function normalizeRoute(route: string | null | undefined): string | null {
  if (!route || typeof route !== "string") return null;
  const trimmed = route.trim();
  if (!trimmed.startsWith("/")) return null;
  for (const prefix of IGNORED_ROUTE_PREFIXES) {
    if (trimmed === prefix || trimmed.startsWith(`${prefix}/`)) {
      return null;
    }
  }
  return trimmed;
}

export function readNavStack(storage?: Pick<Storage, "getItem"> | null): string[] {
  const target =
    storage ?? (typeof window !== "undefined" ? window.sessionStorage : null);
  if (!target) return [];
  try {
    const raw = target.getItem(NAV_STACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean: string[] = [];
    for (const item of parsed) {
      const normalized = normalizeRoute(item);
      if (normalized) clean.push(normalized);
    }
    return clean.slice(-MAX_NAV_STACK_LENGTH);
  } catch {
    return [];
  }
}

export function writeNavStack(
  stack: string[],
  storage?: Pick<Storage, "setItem"> | null
): void {
  const target =
    storage ?? (typeof window !== "undefined" ? window.sessionStorage : null);
  if (!target) return;
  try {
    target.setItem(
      NAV_STACK_STORAGE_KEY,
      JSON.stringify(stack.slice(-MAX_NAV_STACK_LENGTH))
    );
  } catch {
    // Ignore storage quota or private-mode restriction
  }
}

/**
 * Push a visited route onto the bounded in-app navigation stack.
 * Handles browser back-stepping cleanly by popping when the user returns to top - 1,
 * ignores `/login` and `/api`, and avoids consecutive duplicate entries.
 */
export function recordRouteVisit(
  route: string | null | undefined,
  storage?: Pick<Storage, "getItem" | "setItem"> | null
): string[] {
  const normalized = normalizeRoute(route);
  const current = readNavStack(storage);
  if (!normalized) return current;

  const last = current[current.length - 1];
  if (last === normalized) return current;

  const prev = current.length >= 2 ? current[current.length - 2] : null;
  const next =
    prev === normalized
      ? current.slice(0, -1)
      : [...current, normalized].slice(-MAX_NAV_STACK_LENGTH);

  writeNavStack(next, storage);
  return next;
}

/**
 * Peek the previous meaningful in-app route without mutating history.
 */
export function resolveSmartBackTarget(
  currentRoute: string | null | undefined,
  fallbackHref: string,
  storage?: Pick<Storage, "getItem"> | null
): string {
  const currentNorm = normalizeRoute(currentRoute);
  const stack = readNavStack(storage);
  if (stack.length === 0) return fallbackHref;

  // Walk backward past currentRoute (or identical entries) to find prior distinct route
  for (let i = stack.length - 1; i >= 0; i--) {
    const candidate = stack[i];
    if (currentNorm && candidate === currentNorm) continue;
    return candidate;
  }

  return fallbackHref;
}

/**
 * Pop the active route before navigating back so sequential Back presses
 * walk cleanly up the user's real navigation trail instead of looping.
 */
export function popSmartBackTarget(
  currentRoute: string | null | undefined,
  fallbackHref: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null
): string {
  const currentNorm = normalizeRoute(currentRoute);
  const stack = readNavStack(storage);
  if (stack.length === 0) return fallbackHref;

  let trimmed = stack;
  if (currentNorm && trimmed[trimmed.length - 1] === currentNorm) {
    trimmed = trimmed.slice(0, -1);
  }

  const target = trimmed[trimmed.length - 1] ?? fallbackHref;
  writeNavStack(trimmed, storage);
  return target;
}
