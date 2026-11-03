/** A function next to this one: the code that uses it, or what it uses. */
export interface Hop { id: string; label: string }

/** What a trace button does: nothing to go to, go straight there, or let the reviewer pick. */
export function traceChoice(hops: Hop[] | null): 'off' | 'jump' | 'pick' {
  return hops === null || hops.length === 0 ? 'off' : hops.length === 1 ? 'jump' : 'pick';
}
