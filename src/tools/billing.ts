import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WarpClient } from "../client.js";
import { errorResult, formatBinary, formatResponse } from "../utils/formatting.js";
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  IDEMPOTENT_WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "../annotations.js";
import { localPagingShape, pageList, listPageShape } from "../utils/paging.js";

// GET /v1/billing/ledger takes only `limit` (at most 500), newest first.
const LEDGER_MAX_ROWS = 500;

function ledgerPage(res: unknown, page: number, perPage: number): unknown {
  if (typeof res !== "object" || res === null) return res;
  const env = res as Record<string, unknown> & { data?: unknown };
  if (!Array.isArray(env.data)) return res;
  const rows = env.data;
  const start = (page - 1) * perPage;
  return {
    ...env,
    data: rows.slice(start, start + perPage),
    pagination: {
      page,
      per_page: perPage,
      // A full fetch means older rows may exist, up to the API's 500.
      has_more: rows.length === page * perPage && page * perPage < LEDGER_MAX_ROWS,
    },
  };
}

const invoiceId = z.string().describe("Invoice id (from bill_list_invoices)");
const cardId = z
  .string()
  .describe("Saved card id (from bill_list_payment_methods)");
const paymentId = z.string().describe("Card payment id (from bill_list_payments)");

// Money on the payments routes is a dollar string with at most two decimals;
// the API refuses JSON numbers.
const dollars = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, 'A dollar amount as a string, e.g. "250.00"');

export function registerBillingTools(
  server: McpServer,
  client: WarpClient
): void {
  server.registerTool(
    "bill_get_balance",
    {
      title: "Get billing balance snapshot",
      description:
        "Get your full billing balance snapshot: current_balance, credit_limit, available, billing_suspended and currency. Use for billing questions such as whether the account can make calls; for just the prepaid number use acct_get_balance. Errors: NO_ACTIVE_CUSTOMER; INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/billing/balance"))
  );

  server.registerTool(
    "bill_list_ledger",
    {
      title: "List ledger transactions",
      description:
        "List your billing ledger journal (one row per charge, payment or adjustment), most recent first. Use to trace a single charge, e.g. 'why did my balance drop yesterday'; for what a period was spent on use bill_get_ledger_statement. Paged: page and per_page (up to 50); pagination gives page, per_page and has_more. The API returns at most the 500 most recent entries and has no date filter, so page x per_page may not exceed 500; older entries are reachable only as totals in bill_get_ledger_statement. Errors: NO_ACTIVE_CUSTOMER; INTERNAL_ERROR (500).",
      inputSchema: {
        page: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Page, 1-based (default 1); page x per_page may not exceed 500"),
        per_page: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Entries per page, 1-50 (default 50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) => {
      const p = page ?? 1;
      const pp = per_page ?? 50;
      if (p * pp > LEDGER_MAX_ROWS) {
        return errorResult(
          `page x per_page is ${p * pp}; the ledger API returns at most the ${LEDGER_MAX_ROWS} most recent entries. Use a smaller page, or bill_get_ledger_statement for older periods.`
        );
      }
      // The API has only a limit: fetch the rows up to the end of this page
      // and show the page. Every fetched row is on this page or an earlier one.
      const res = await client.get("/v1/billing/ledger", { limit: p * pp });
      return formatResponse(ledgerPage(res, p, pp));
    }
  );

  server.registerTool(
    "bill_get_ledger_statement",
    {
      title: "Get ledger statement by SKU",
      description:
        "Roll your ledger up per SKU for a date range, to see what a period was spent on: lines per SKU plus charge_total and net_amount. from is inclusive (default 30 days ago), to is exclusive (default now); both take RFC3339 or YYYY-MM-DD. The raw journal (bill_list_ledger) stays the place to reconcile a single charge. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages.",
      inputSchema: {
        ...localPagingShape,
        from: z
          .string()
          .optional()
          .describe('Inclusive start, RFC3339 or YYYY-MM-DD, e.g. "2026-11-01" (default 30 days ago)'),
        to: z
          .string()
          .optional()
          .describe('Exclusive end, RFC3339 or YYYY-MM-DD, e.g. "2026-12-01" (default now)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ from, to, page, per_page }) =>
      formatResponse(
        pageList(await client.get("/v1/billing/ledger/statement", { from, to }), page, per_page, "lines")
      )
  );

  server.registerTool(
    "bill_list_invoices",
    {
      title: "List invoices",
      description:
        "List your invoices, newest billing period first. Use to find an invoice id before fetching it with bill_get_invoice. Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NO_ACTIVE_CUSTOMER; INTERNAL_ERROR (500).",
      inputSchema: { ...localPagingShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) => formatResponse(pageList(await client.get("/v1/invoices"), page, per_page))
  );

  server.registerTool(
    "bill_get_invoice",
    {
      title: "Get an invoice",
      description:
        "Get one invoice in full: header (number, period, status, totals, balance_due), lines, tax lines and payment applications. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NO_ACTIVE_CUSTOMER; NOT_FOUND (404, not found or not yours); INTERNAL_ERROR (500).",
      inputSchema: { ...listPageShape, invoice_id: invoiceId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ invoice_id, list_page, list_per_page }) =>
      formatResponse(await client.get(`/v1/invoices/${invoice_id}`), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  server.registerTool(
    "bill_get_invoice_html",
    {
      title: "Render invoice as HTML",
      description:
        "Render one invoice as a branded HTML document (returned as text). Use when the user wants a presentable invoice; for structured data use bill_get_invoice, for the PDF bill_get_invoice_pdf. Errors (JSON): NO_ACTIVE_CUSTOMER; NOT_FOUND (404, not found or not yours); INTERNAL_ERROR (500).",
      inputSchema: { invoice_id: invoiceId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ invoice_id }) =>
      formatResponse(await client.get(`/v1/invoices/${invoice_id}/html`))
  );

  server.registerTool(
    "bill_get_invoice_pdf",
    {
      title: "Download invoice PDF",
      description:
        "Render one invoice to PDF and return it as an attached file (application/pdf, base64). Use when the user wants the invoice document itself. Errors (JSON): NO_ACTIVE_CUSTOMER; NOT_FOUND (404, not found or not yours); GATEWAY_UNAVAILABLE (503, the PDF renderer is unavailable; try again or use bill_get_invoice_html).",
      inputSchema: { invoice_id: invoiceId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ invoice_id }) =>
      formatBinary(
        await client.getBinary(`/v1/invoices/${invoice_id}/pdf`),
        `warp://invoices/${encodeURIComponent(invoice_id)}.pdf`
      )
  );

  // ---------------------------------------------------------------------
  // Card payments. Adding a card is portal-only: the card number goes from
  // the browser's card form straight to the card vault, never through WARP.
  // ---------------------------------------------------------------------

  server.registerTool(
    "bill_get_payments_overview",
    {
      title: "Get card payments overview",
      description:
        'Get the card payments summary: account_type, balance, owed_now and open_invoices, the default card and saved cards, invoice autopay (autopay.disabled_by_ringer is true when Ringer support turned it off), auto-recharge, and the payment limits. Money is a decimal string with two places. When card payments are not available the answer is exactly {"enabled": false}. A list inside longer than list_per_page (default 50) is cut with _meta; list_page shows the next page. Errors: NO_ACTIVE_CUSTOMER; INTERNAL_ERROR (500).',
      inputSchema: { ...listPageShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ list_page, list_per_page }) =>
      formatResponse(await client.get("/v1/billing/payments/overview"), { listPage: list_page ?? 1, listPerPage: list_per_page })
  );

  server.registerTool(
    "bill_list_payment_methods",
    {
      title: "List saved cards",
      description:
        "List your saved cards (id, brand, last4, expiry, funding, cardholder_name, is_default, status active | pending_verification | deactivated | expired | revoked). Removed cards and cards that failed verification are not listed; a deactivated card declined every automatic attempt. Adding a card is done in the WARP portal (the card form sends the number straight to the card vault). Paged by the tool: page and per_page (up to 50); pagination gives total and total_pages. Errors: NO_ACTIVE_CUSTOMER; PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { ...localPagingShape },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ page, per_page }) =>
      formatResponse(pageList(await client.get("/v1/billing/payment-methods"), page, per_page))
  );

  server.registerTool(
    "bill_set_default_payment_method",
    {
      title: "Make a card the default",
      description:
        "Make an active card the default: manual payments, invoice autopay and auto-recharge try it first. Returns your cards. More than 50 cards are cut to 50 here; bill_list_payment_methods pages them. Hosted connectors approved through OAuth cannot use it (403 FORBIDDEN); it needs an API key given billing:write. Errors: NO_ACTIVE_CUSTOMER; IMPERSONATION_READ_ONLY (403); INVALID_ID (400); NOT_FOUND (404); CARD_NOT_USABLE; PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { id: cardId },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(
        await client.post(`/v1/billing/payment-methods/${id}/default`)
      )
  );

  server.registerTool(
    "bill_remove_payment_method",
    {
      title: "Remove a saved card",
      description:
        "Remove a saved card; it is never charged again. Removing the default card while another active card exists needs new_default, the card to make default instead. Removing your last card turns invoice autopay off. Returns your remaining cards. More than 50 cards are cut to 50 here; bill_list_payment_methods pages them. Hosted connectors approved through OAuth cannot use it (403 FORBIDDEN); it needs an API key given billing:write. Errors: NO_ACTIVE_CUSTOMER; IMPERSONATION_READ_ONLY (403); INVALID_ID, INVALID_PARAM (400); NOT_FOUND (404); NEW_DEFAULT_REQUIRED; CARD_NOT_USABLE; PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: {
        id: cardId,
        new_default: z
          .string()
          .optional()
          .describe("Card id to make the default instead (required when removing the default card while another active card exists)"),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ id, new_default }) =>
      formatResponse(
        await client.delete(`/v1/billing/payment-methods/${id}`, {
          new_default,
        })
      )
  );

  server.registerTool(
    "bill_list_payments",
    {
      title: "List card payments",
      description:
        "List your most recent card charges, newest first: manual payments, invoice autopay and auto-recharge. refunded is the amount returned to the card and return_kind says whether it was a refund or a void (null when nothing was returned). The full money history is the ledger (bill_list_ledger). Errors: NO_ACTIVE_CUSTOMER; INVALID_PARAM (400); PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("How many (1-50, default 10)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ limit }) =>
      formatResponse(await client.get("/v1/billing/payments", { limit }))
  );

  server.registerTool(
    "bill_get_payment",
    {
      title: "Get a card payment",
      description:
        "Get one of your card charges: amount, fee, total, status, kind, card, invoice, refunded and return_kind. Errors: NO_ACTIVE_CUSTOMER; INVALID_ID (400); NOT_FOUND (404); PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { id: paymentId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.get(`/v1/billing/payments/${id}`))
  );

  server.registerTool(
    "bill_get_payment_receipt",
    {
      title: "Get a card payment receipt",
      description:
        "Get the receipt for a succeeded card payment as an HTML page (returned as text; the same receipt that is emailed). A payment that has not succeeded has no receipt (404). Errors (JSON): NO_ACTIVE_CUSTOMER; INVALID_ID (400); NOT_FOUND (404); PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: { id: paymentId },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ id }) =>
      formatResponse(await client.get(`/v1/billing/payments/${id}/receipt`))
  );

  server.registerTool(
    "bill_pay",
    {
      title: "Pay by card",
      description:
        'CHARGES A REAL CARD NOW: confirm amount and card with the user first. amount is a dollar string ("1000.00", $10.00 to $10,000.00) and excludes the 2.5% card fee, which is added (charged amount + fee; amount credited). invoice_id: paid first (excess to other open invoices), else your balance; no payment_method_id: the default card. An Idempotency-Key is always sent (yours or a generated one, returned): a repeat with the same key and request never charges twice. data.status: succeeded or processing (do not pay again). Hosted connectors approved through OAuth cannot use it (403 FORBIDDEN); it needs an API key given billing:write. Errors: CARD_DECLINED (402, details.payment_id); PAYMENTS_UNAVAILABLE (503, nothing was charged); IDEMPOTENCY_CONFLICT (409, key used for another request); VALIDATION_ERROR, INVALID_PAYLOAD, INVALID_IDEMPOTENCY_KEY, AMOUNT_OUT_OF_RANGE, NOT_FOUND (not your card), CARD_NOT_USABLE, NO_ACTIVE_CARD, INVOICE_NOT_PAYABLE, IMPERSONATION_READ_ONLY, NO_ACTIVE_CUSTOMER, INTERNAL_ERROR.',
      inputSchema: {
        amount: dollars.describe(
          'Amount to credit, a dollar string ("1000.00"), $10.00 to $10,000.00, before the 2.5% card fee'
        ),
        invoice_id: z
          .string()
          .optional()
          .describe("Invoice to pay first (from bill_list_invoices); omit to credit your balance"),
        payment_method_id: z
          .string()
          .optional()
          .describe("Card to charge (from bill_list_payment_methods); omit for the default card"),
        idempotency_key: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Idempotency-Key, at most 200 characters. Omit to have one generated; reuse the returned key when retrying this payment."
          ),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async ({ amount, invoice_id, payment_method_id, idempotency_key }) => {
      const key = idempotency_key ?? randomUUID();
      const result = formatResponse(
        await client.post(
          "/v1/billing/payments",
          { amount, invoice_id, payment_method_id },
          undefined,
          { headers: { "Idempotency-Key": key } }
        )
      );
      result.content.push({
        type: "text",
        text: `Idempotency-Key for this payment: ${key}. If the outcome is unknown (a timeout, an interrupted request or a 500), call bill_pay again with the same arguments and idempotency_key "${key}": a payment made under this key is returned and the card is never charged twice. A different key is a new payment.`,
      });
      return result;
    }
  );

  server.registerTool(
    "bill_get_auto_recharge",
    {
      title: "Get auto-recharge",
      description:
        "Get the prepaid auto-recharge setting: enabled, threshold and amount (dollar strings), updated_at, and available (true for prepaid accounts only). Errors: NO_ACTIVE_CUSTOMER; PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => formatResponse(await client.get("/v1/billing/auto-recharge"))
  );

  server.registerTool(
    "bill_update_auto_recharge",
    {
      title: "Update auto-recharge",
      description:
        'Turn prepaid auto-recharge on or off, or change it: enabled is required on every call, and threshold and amount are required when it is true. When enabled, the default card is charged amount (plus the 2.5% card fee) whenever the balance falls below threshold, at most once every 15 minutes. threshold and amount are dollar strings with at most two decimals ("250.00"); amount must be $10.00 to $10,000.00, and an active card is required. Prepaid accounts only. A portal session needs a fresh 2FA step-up; an API key does not. Hosted connectors approved through OAuth cannot use it (403 FORBIDDEN); it needs an API key given billing:write. Errors: NO_ACTIVE_CUSTOMER; STEP_UP_REQUIRED, IMPERSONATION_READ_ONLY (403); VALIDATION_ERROR, INVALID_PAYLOAD, AMOUNT_OUT_OF_RANGE (400); AUTO_RECHARGE_UNAVAILABLE; NO_ACTIVE_CARD; PAYMENTS_UNAVAILABLE (503); INTERNAL_ERROR (500).',
      inputSchema: {
        enabled: z
          .boolean()
          .describe("Turn auto-recharge on or off; required on every call, so send the current value to change only threshold or amount"),
        threshold: dollars
          .optional()
          .describe('Recharge when the balance falls below this, e.g. "250.00"'),
        amount: dollars
          .optional()
          .describe('Amount to add each time, $10.00 to $10,000.00, e.g. "500.00"'),
      },
      annotations: IDEMPOTENT_WRITE_ANNOTATIONS,
    },
    async ({ enabled, threshold, amount }) =>
      formatResponse(
        await client.put("/v1/billing/auto-recharge", {
          enabled,
          threshold,
          amount,
        })
      )
  );
}
