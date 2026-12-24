import { storedMemoryId } from "../src/mcp-client";
import { parseSearchResults } from "../src/recall";

/** ID of the memory this run stored, or null. The live test updates and deletes
 *  this ID, so it must never come from another run's memory. */
export function findOwnMemoryId(storeText: string, recallText: string, marker: string): string | null {
  return storedMemoryId(storeText) ?? parseSearchResults(recallText).find(m => m.id && m.content.includes(marker))?.id ?? null;
}
