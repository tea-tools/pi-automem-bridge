import { parseSearchResults } from "../src/recall";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** ID of the memory this run stored, or null. The live test updates and deletes
 *  this ID, so it must never come from another run's memory. */
export function findOwnMemoryId(storeText: string, recallText: string, marker: string): string | null {
  const stored = new Set(storeText.match(UUID) || []);
  if (stored.size === 1) return [...stored][0];
  return parseSearchResults(recallText).find(m => m.id && m.content.includes(marker))?.id ?? null;
}
