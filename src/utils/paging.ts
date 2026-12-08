import { z } from "zod";

// Tool output shows at most 50 items of any array (formatResponse). Several
// customer endpoints return a whole list with no paging parameters, so a list
// longer than 50 would be cut with no input able to reach the rest. Those
// tools page the list themselves: every row the API returned is reachable by
// some page, and one page never exceeds what the output can show.
export const LOCAL_PAGE_CAP = 50;

export const localPage = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe("Page of the list, 1-based (default 1)");

export const localPerPage = z
  .number()
  .int()
  .min(1)
  .max(LOCAL_PAGE_CAP)
  .optional()
  .describe("Items per page, 1-50 (default 50)");

export const localPagingShape = { page: localPage, per_page: localPerPage };

// One sentence for descriptions; kept short for the 1,024-character budget.
export const LOCAL_PAGING_NOTE =
  "Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages.";

function paginate(
  items: unknown[],
  page: number,
  perPage: number
): { items: unknown[]; pagination: Record<string, number> } {
  const total = items.length;
  const start = (page - 1) * perPage;
  return {
    items: items.slice(start, start + perPage),
    pagination: {
      page,
      per_page: perPage,
      total,
      total_pages: Math.max(1, Math.ceil(total / perPage)),
    },
  };
}

// Pages the list in an API envelope. With no key the list is `data` itself
// and `pagination` is added next to `data`; with a key the list is
// `data[key]` and `pagination` is added inside `data`. Any other shape (an
// error, an unexpected body) passes through unchanged.
export function pageList(
  res: unknown,
  page: number | undefined,
  perPage: number | undefined,
  key?: string
): unknown {
  if (typeof res !== "object" || res === null) return res;
  const env = res as Record<string, unknown> & { data?: unknown };
  const p = page ?? 1;
  const pp = perPage ?? LOCAL_PAGE_CAP;
  if (key === undefined) {
    if (!Array.isArray(env.data)) return res;
    const { items, pagination } = paginate(env.data, p, pp);
    return { ...env, data: items, pagination };
  }
  const data = env.data as Record<string, unknown> | undefined;
  if (typeof data !== "object" || data === null || !Array.isArray(data[key])) {
    return res;
  }
  const { items, pagination } = paginate(data[key] as unknown[], p, pp);
  return { ...env, data: { ...data, [key]: items, pagination } };
}

// For record tools whose result holds lists that can be long (an invoice's
// lines, a port's TNs per carrier group): which page of each such list to
// show, and how many items a page holds. Passed to formatResponse as
// { listPage, listPerPage }.
export const listPageInput = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe(
    "For lists inside the result longer than list_per_page: which page to show, 1-based (default 1). Each cut list carries _meta with its total and list_pages."
  );

export const listPerPageInput = z
  .number()
  .int()
  .min(1)
  .max(LOCAL_PAGE_CAP)
  .optional()
  .describe(
    "Items per page for list_page, 1-50 (default 50). Use a smaller value when the output is cut at 40,000 characters; the cut note names the values that fit, or says that none does."
  );

export const listPageShape = { list_page: listPageInput, list_per_page: listPerPageInput };

export const LIST_PAGE_NOTE =
  "A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page.";
