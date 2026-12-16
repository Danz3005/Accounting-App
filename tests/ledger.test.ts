import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog } from "@/db/schema";
import {
  closePeriod,
  countEntries,
  createAccount,
  createEntry,
  createFiscalYear,
  deleteDraft,
  generalLedger,
  LedgerError,
  listEntries,
  listPeriods,
  postEntry,
  reopenPeriod,
  reverseEntry,
  trialBalance,
  updateAccount,
  updateDraft,
  findPeriodForDate,
  accountBalances,
} from "@/lib/ledger";
import { formatMoney, parseAmount } from "@/lib/money";
import { db, freshCompany } from "./helpers";

async function expectLedgerError(p: Promise<unknown>, code: LedgerError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected LedgerError ${code}`).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
  return err as LedgerError;
}

describe("money", () => {
  it("parses amounts exactly", () => {
    expect(parseAmount("1,234.5")).toBe("1234.5000");
    expect(parseAmount("")).toBe("0.0000");
    expect(parseAmount("0.1")).toBe("0.1000");
    expect(() => parseAmount("-5")).toThrow();
    expect(() => parseAmount("1.23456")).toThrow();
    expect(() => parseAmount("abc")).toThrow();
    expect(() => parseAmount("1e5")).toThrow();
  });

  it("formats amounts for display", () => {
    expect(formatMoney("1234567.5000")).toBe("1,234,567.50");
    expect(formatMoney("-0.1250")).toBe("-0.125");
    expect(formatMoney("0", { blankZero: true })).toBe("");
  });
});

describe("posting journal entries", () => {
  it("posts a balanced entry and numbers entries gaplessly", async () => {
    const { companyId, cash, capital, rent } = await freshCompany();
    const e1 = await createEntry(
      db,
      companyId,
      {
        date: "2026-01-05",
        description: "Owner investment",
        lines: [
          { accountId: cash, debit: "10000" },
          { accountId: capital, credit: "10000" },
        ],
      },
      { post: true },
    );
    expect(e1.status).toBe("posted");
    expect(e1.entryNumber).toBe(1);
    expect(e1.totalDebit).toBe("10000.0000");

    const e2 = await createEntry(
      db,
      companyId,
      {
        date: "2026-01-06",
        description: "January rent",
        lines: [
          { accountId: rent, debit: "1500.25" },
          { accountId: cash, credit: "1500.25" },
        ],
      },
      { post: true },
    );
    expect(e2.entryNumber).toBe(2);
  });

  it("adds up decimals exactly (no floating-point drift)", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    // 0.1 + 0.2 = 0.3 must balance exactly.
    const e = await createEntry(
      db,
      companyId,
      {
        date: "2026-02-01",
        description: "Small sales",
        lines: [
          { accountId: cash, debit: "0.1" },
          { accountId: cash, debit: "0.2" },
          { accountId: revenue, credit: "0.3" },
        ],
      },
      { post: true },
    );
    expect(e.status).toBe("posted");
  });

  it("rejects an unbalanced entry and writes nothing", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const err = await expectLedgerError(
      createEntry(
        db,
        companyId,
        {
          date: "2026-01-05",
          description: "Bad",
          lines: [
            { accountId: cash, debit: "100" },
            { accountId: revenue, credit: "99.99" },
          ],
        },
        { post: true },
      ),
      "UNBALANCED",
    );
    expect(err.message).toMatch(/must be equal/);
    expect(await listEntries(db, companyId)).toHaveLength(0);
  });

  it("rejects entries with fewer than two lines", async () => {
    const { companyId, cash } = await freshCompany();
    await expectLedgerError(
      createEntry(
        db,
        companyId,
        { date: "2026-01-05", description: "One line", lines: [{ accountId: cash, debit: "5" }] },
        { post: true },
      ),
      "VALIDATION",
    );
  });

  it("rejects lines that are both debit and credit, zero, or negative", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const base = { date: "2026-01-05", description: "Lines" };
    const both = await expectLedgerError(
      createEntry(db, companyId, {
        ...base,
        lines: [
          { accountId: cash, debit: "5", credit: "5" },
          { accountId: revenue, credit: "5" },
        ],
      }),
      "VALIDATION",
    );
    expect(both.details?.lineErrors).toEqual({ 0: "A line can have a debit or a credit, not both" });

    await expectLedgerError(
      createEntry(db, companyId, {
        ...base,
        lines: [
          { accountId: cash, debit: "0" },
          { accountId: revenue, credit: "" },
        ],
      }),
      "VALIDATION",
    );
    await expectLedgerError(
      createEntry(db, companyId, {
        ...base,
        lines: [
          { accountId: cash, debit: "-5" },
          { accountId: revenue, credit: "-5" },
        ],
      }),
      "VALIDATION",
    );
  });

  it("refuses header, inactive and other-company accounts", async () => {
    const { companyId, acct, cash, revenue } = await freshCompany();
    const other = await freshCompany();
    const lines = (accountId: number) => [
      { accountId, debit: "10" },
      { accountId: revenue, credit: "10" },
    ];
    const base = { date: "2026-01-05", description: "Accounts" };

    await expectLedgerError(createEntry(db, companyId, { ...base, lines: lines(acct("1000")) }), "ACCOUNT_INVALID");
    await expectLedgerError(createEntry(db, companyId, { ...base, lines: lines(other.cash) }), "ACCOUNT_INVALID");

    await updateAccount(db, companyId, cash, { isActive: false });
    await expectLedgerError(createEntry(db, companyId, { ...base, lines: lines(cash) }), "ACCOUNT_INVALID");
  });

  it("enforces unique account codes per company", async () => {
    const { companyId } = await freshCompany();
    await expectLedgerError(
      createAccount(db, companyId, { code: "1020", name: "Duplicate", type: "asset" }),
      "CONFLICT",
    );
  });
});

describe("journal list", () => {
  it("filters by status, period and search, pages, and counts what it lists", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const lines = [
      { accountId: cash, debit: "10" },
      { accountId: revenue, credit: "10" },
    ];
    await createEntry(db, companyId, { date: "2026-03-01", description: "March sale", reference: "R-1", lines }, { post: true });
    await createEntry(db, companyId, { date: "2026-04-01", description: "April sale", lines }, { post: true });
    await createEntry(db, companyId, { date: "2026-04-15", description: "Pending 100%", lines });
    const descriptions = async (o: Parameters<typeof listEntries>[2]) =>
      (await listEntries(db, companyId, o)).map((e) => e.description);

    expect(await descriptions({ status: "posted" })).toEqual(["April sale", "March sale"]);
    expect(await descriptions({ from: "2026-04-01", to: "2026-04-30" })).toEqual(["Pending 100%", "April sale"]);
    expect(await descriptions({ search: "r-1" })).toEqual(["March sale"]);
    expect(await descriptions({ search: "#2" })).toEqual(["April sale"]);
    expect(await descriptions({ search: "100%" })).toEqual(["Pending 100%"]);
    expect(await descriptions({ search: "5%" })).toEqual([]);
    expect(await descriptions({ limit: 1, offset: 1 })).toEqual(["April sale"]);
    expect(await countEntries(db, companyId)).toBe(3);
    expect(await countEntries(db, companyId, { status: "posted", to: "2026-03-31" })).toBe(1);
  });
});

describe("drafts", () => {
  it("can save an unbalanced draft, but not post it until fixed", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const draft = await createEntry(db, companyId, {
      date: "2026-03-01",
      description: "Work in progress",
      lines: [{ accountId: cash, debit: "50" }],
    });
    expect(draft.status).toBe("draft");
    expect(draft.entryNumber).toBeNull();

    await expectLedgerError(postEntry(db, companyId, draft.id), "VALIDATION");

    const fixed = await updateDraft(
      db,
      companyId,
      draft.id,
      {
        date: "2026-03-01",
        description: "Cash sale",
        lines: [
          { accountId: cash, debit: "50" },
          { accountId: revenue, credit: "50" },
        ],
      },
      { post: true },
    );
    expect(fixed.status).toBe("posted");
    expect(fixed.entryNumber).toBe(1);
  });

  it("drafts do not affect balances, and can be deleted", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const draft = await createEntry(db, companyId, {
      date: "2026-03-01",
      description: "Draft",
      lines: [
        { accountId: cash, debit: "75" },
        { accountId: revenue, credit: "75" },
      ],
    });
    const tb = await trialBalance(db, companyId);
    expect(tb.rows).toHaveLength(0);

    await deleteDraft(db, companyId, draft.id);
    expect(await listEntries(db, companyId)).toHaveLength(0);
  });

  it("a failed post does not consume an entry number", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const bad = await createEntry(db, companyId, {
      date: "2026-03-01",
      description: "Unbalanced draft",
      lines: [
        { accountId: cash, debit: "10" },
        { accountId: revenue, credit: "9" },
      ],
    });
    await expectLedgerError(postEntry(db, companyId, bad.id), "UNBALANCED");
    const good = await createEntry(
      db,
      companyId,
      {
        date: "2026-03-01",
        description: "Good",
        lines: [
          { accountId: cash, debit: "10" },
          { accountId: revenue, credit: "10" },
        ],
      },
      { post: true },
    );
    expect(good.entryNumber).toBe(1);
  });
});

describe("posted entries are immutable", () => {
  it("cannot be edited, deleted or posted twice through the service", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const input = {
      date: "2026-04-01",
      description: "Sale",
      lines: [
        { accountId: cash, debit: "200" },
        { accountId: revenue, credit: "200" },
      ],
    };
    const e = await createEntry(db, companyId, input, { post: true });
    await expectLedgerError(updateDraft(db, companyId, e.id, input), "IMMUTABLE");
    await expectLedgerError(deleteDraft(db, companyId, e.id), "IMMUTABLE");
    await expectLedgerError(postEntry(db, companyId, e.id), "IMMUTABLE");
  });
});

describe("reversals", () => {
  it("posts a mirror entry that cancels the original", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const e = await createEntry(
      db,
      companyId,
      {
        date: "2026-05-01",
        description: "Mistaken sale",
        lines: [
          { accountId: cash, debit: "300" },
          { accountId: revenue, credit: "300" },
        ],
      },
      { post: true },
    );
    const r = await reverseEntry(db, companyId, e.id, { date: "2026-05-02" });
    expect(r.status).toBe("posted");
    expect(r.entryNumber).toBe(2);
    expect(r.reversalOf?.id).toBe(e.id);
    expect(r.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [cash, "0.0000", "300.0000"],
      [revenue, "300.0000", "0.0000"],
    ]);

    const tb = await trialBalance(db, companyId);
    expect(tb.rows).toHaveLength(0);
    expect(tb.balanced).toBe(true);

    const original = await listEntries(db, companyId);
    expect(original.find((x) => x.id === e.id)?.isReversed).toBe(true);
  });

  it("cannot reverse twice, reverse a reversal, or reverse a draft", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const lines = [
      { accountId: cash, debit: "1" },
      { accountId: revenue, credit: "1" },
    ];
    const e = await createEntry(db, companyId, { date: "2026-05-01", description: "x", lines }, { post: true });
    const r = await reverseEntry(db, companyId, e.id, { date: "2026-05-01" });
    await expectLedgerError(reverseEntry(db, companyId, e.id, { date: "2026-05-01" }), "ALREADY_REVERSED");
    await expectLedgerError(reverseEntry(db, companyId, r.id, { date: "2026-05-01" }), "VALIDATION");

    const draft = await createEntry(db, companyId, { date: "2026-05-01", description: "d", lines });
    await expectLedgerError(reverseEntry(db, companyId, draft.id, { date: "2026-05-01" }), "VALIDATION");
  });
});

describe("fiscal periods", () => {
  it("blocks posting into a closed period until it is reopened", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const period = await findPeriodForDate(db, companyId, "2026-06-15");
    await closePeriod(db, companyId, period!.id);

    const input = {
      date: "2026-06-15",
      description: "Late entry",
      lines: [
        { accountId: cash, debit: "10" },
        { accountId: revenue, credit: "10" },
      ],
    };
    const err = await expectLedgerError(createEntry(db, companyId, input, { post: true }), "PERIOD_CLOSED");
    expect(err.message).toMatch(/Jun 2026 is closed/);

    // Drafts are still allowed in a closed period; they just cannot be posted.
    const draft = await createEntry(db, companyId, input);
    await expectLedgerError(postEntry(db, companyId, draft.id), "PERIOD_CLOSED");

    await reopenPeriod(db, companyId, period!.id);
    expect((await postEntry(db, companyId, draft.id)).status).toBe("posted");
  });

  it("adds a year once, as twelve open months, and audits closing and reopening", async () => {
    const { companyId } = await freshCompany();
    const added = await createFiscalYear(db, companyId, 2027);
    expect(added.map((p) => p.name)).toEqual([
      "Jan 2027", "Feb 2027", "Mar 2027", "Apr 2027", "May 2027", "Jun 2027",
      "Jul 2027", "Aug 2027", "Sep 2027", "Oct 2027", "Nov 2027", "Dec 2027",
    ]);
    expect(added.every((p) => p.status === "open")).toBe(true);
    expect(added[1].endDate).toBe("2027-02-28");

    const dup = await expectLedgerError(createFiscalYear(db, companyId, 2026), "CONFLICT");
    expect(dup.message).toBe("Fiscal year 2026 already exists.");
    expect((await listPeriods(db, companyId)).length).toBe(24);

    const period = added[0];
    const closed = await closePeriod(db, companyId, period.id);
    expect(closed.status).toBe("closed");
    // Closing twice is a no-op, not a second audit row.
    await closePeriod(db, companyId, period.id);
    await reopenPeriod(db, companyId, period.id);
    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.entityType, "fiscal_period"), eq(auditLog.entityId, period.id)))
      .orderBy(asc(auditLog.id));
    expect(audit.map((a) => a.action)).toEqual(["create", "close", "reopen"]);
  });

  it("adds a year before the books start only when confirmed", async () => {
    const { companyId } = await freshCompany(); // books start in 2026
    const err = await expectLedgerError(createFiscalYear(db, companyId, 2016), "VALIDATION");
    expect(err.message).toBe("2016 is before your books start (2026). Confirm to add it anyway.");
    expect(await findPeriodForDate(db, companyId, "2016-06-15")).toBeUndefined();

    const added = await createFiscalYear(db, companyId, 2025, { beforeBooks: true });
    expect(added).toHaveLength(12);
    // The books now start in 2025; a later year needs no confirmation.
    await expectLedgerError(createFiscalYear(db, companyId, 2024), "VALIDATION");
    expect(await createFiscalYear(db, companyId, 2027)).toHaveLength(12);
  });

  it("will not close another company's period", async () => {
    const { companyId } = await freshCompany();
    const other = await freshCompany();
    const theirs = await findPeriodForDate(db, other.companyId, "2026-01-15");
    await expectLedgerError(closePeriod(db, companyId, theirs!.id), "NOT_FOUND");
    expect((await findPeriodForDate(db, other.companyId, "2026-01-15"))!.status).toBe("open");
  });

  it("blocks posting to a date with no fiscal period", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    await expectLedgerError(
      createEntry(
        db,
        companyId,
        {
          date: "2027-01-01",
          description: "Next year",
          lines: [
            { accountId: cash, debit: "10" },
            { accountId: revenue, credit: "10" },
          ],
        },
        { post: true },
      ),
      "PERIOD_CLOSED",
    );
  });
});

describe("reports", () => {
  it("trial balance always balances", async () => {
    const { companyId, acct } = await freshCompany();
    const codes = ["1010", "1020", "1100", "2010", "3010", "4010", "4020", "5100", "5200", "5300"];
    // Deterministic pseudo-random entries with 2-4 lines each.
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 25; i++) {
      const n = 2 + Math.floor(rand() * 3);
      const debits = Array.from({ length: n - 1 }, () => (Math.floor(rand() * 1_000_000) / 100).toFixed(2));
      const total = debits.reduce((s, d) => s + Math.round(Number(d) * 100), 0);
      const lines = [
        ...debits.map((d) => ({ accountId: acct(codes[Math.floor(rand() * codes.length)]), debit: d })),
        { accountId: acct(codes[Math.floor(rand() * codes.length)]), credit: (total / 100).toFixed(2) },
      ];
      const month = String(1 + Math.floor(rand() * 12)).padStart(2, "0");
      await createEntry(db, companyId, { date: `2026-${month}-10`, description: `Random ${i}`, lines }, { post: true });
    }
    const tb = await trialBalance(db, companyId);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);

    // The sum of all net balances is exactly zero.
    const balances = await accountBalances(db, companyId);
    const totalNet = balances.reduce((s, b) => s + Math.round(Number(b.net) * 10000), 0);
    expect(totalNet).toBe(0);

    // As-of filtering also balances.
    const mid = await trialBalance(db, companyId, { asOf: "2026-06-30" });
    expect(mid.balanced).toBe(true);
  });

  it("general ledger shows opening balance and running balance", async () => {
    const { companyId, cash, capital, rent } = await freshCompany();
    const post = (date: string, lines: Array<{ accountId: number; debit?: string; credit?: string }>) =>
      createEntry(db, companyId, { date, description: `Entry ${date}`, lines }, { post: true });

    await post("2026-01-01", [
      { accountId: cash, debit: "1000" },
      { accountId: capital, credit: "1000" },
    ]);
    await post("2026-02-01", [
      { accountId: rent, debit: "300" },
      { accountId: cash, credit: "300" },
    ]);
    await post("2026-02-15", [
      { accountId: cash, debit: "50" },
      { accountId: capital, credit: "50" },
    ]);

    const gl = await generalLedger(db, companyId, cash, { from: "2026-02-01", to: "2026-02-28" });
    expect(gl.account.normal).toBe("debit");
    expect(gl.openingBalance).toBe("1000.0000");
    expect(gl.lines.map((l) => l.balance)).toEqual(["700.0000", "750.0000"]);
    expect(gl.closingBalance).toBe("750.0000");

    // Credit-normal account shows positive balances for credits.
    const cap = await generalLedger(db, companyId, capital);
    expect(cap.account.normal).toBe("credit");
    expect(cap.closingBalance).toBe("1050.0000");
  });
});

describe("concurrency", () => {
  it("sets up many companies in parallel without deadlocking", async () => {
    const companies = await Promise.all(Array.from({ length: 8 }, () => freshCompany()));
    expect(new Set(companies.map((c) => c.companyId)).size).toBe(8);
  });

  it("parallel postings get unique, gapless numbers", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        createEntry(
          db,
          companyId,
          {
            date: "2026-07-01",
            description: `Parallel ${i}`,
            lines: [
              { accountId: cash, debit: "1" },
              { accountId: revenue, credit: "1" },
            ],
          },
          { post: true },
        ),
      ),
    );
    const numbers = results.map((r) => r.entryNumber).sort((a, b) => a! - b!);
    expect(numbers).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });
});
