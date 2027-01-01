/** Times as the database keeps them. */

/** So many milliseconds after another time, or before it. */
export const isoAfter = (at: Date, ms: number) => new Date(at.getTime() + ms).toISOString();

/** A stored time, a millisecond earlier. */
export const justBefore = (at: string) => isoAfter(new Date(at), -1);
export const msSince = (at: string, now: Date) => now.getTime() - new Date(at).getTime();

/** When the month of this moment began, in UTC. */
export const monthStart = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth())).toISOString();
