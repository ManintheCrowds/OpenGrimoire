/** Browser-local Bestiary cursor. Stores only a timestamp, never digest contents. */
export const BESTIARY_VISIT_KEY = 'opengrimoire:bestiary:last-visit:v1';

let memory: string | null = null;
let useMemory = false;

function valid(value: string | null): value is string {
  if (!value || value.length > 40) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString() === value;
}

export function readBestiaryVisit(): string | null {
  if (typeof window === 'undefined') return null;
  if (useMemory) return memory;
  try {
    const value = window.localStorage.getItem(BESTIARY_VISIT_KEY);
    return valid(value) ? value : null;
  } catch {
    useMemory = true;
    return memory;
  }
}

/** Returns false when browser storage is unavailable and only memory could be used. */
export function writeBestiaryVisit(value: string): boolean {
  if (typeof window === 'undefined' || !valid(value)) return false;
  memory = value;
  try {
    window.localStorage.setItem(BESTIARY_VISIT_KEY, value);
    useMemory = false;
    return true;
  } catch {
    useMemory = true;
    return false;
  }
}
