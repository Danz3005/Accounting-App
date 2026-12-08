# Banking

Bank accounts, spending and receiving money, statement import, matching and bank reconciliation.

**Code:** `src/lib/banking`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

> **Switched off for now.** `BANKING_ENABLED` in `src/lib/banking/enabled.ts` is `false`, so the app offers none of this: there is no Banking menu, every page under `/banking` answers 404, the banking actions are refused and the bank exports answer 404. Set it to `true` to bring everything back; nothing else needs to change. The tables, the triggers, `src/lib/banking` and its tests are untouched, so what follows still describes how it works.
>
> While it is off:
> - the bank accounts a company already has stay (new companies still get one for 1010 and 1020), and the cash flow statement keeps using them as "cash";
> - a new ledger account can't be marked as a bank account, so it won't count as cash on the cash flow statement, and no bank account in a foreign currency can be created (pay and receive in the base currency instead);
> - payments and refunds are unaffected: they post to a ledger account, not to a bank account screen.

Banking checks the books against the bank. Reconciling posts nothing, and imported statement rows are the bank's side of the story, never ledger data. The ledger only changes when you record money yourself: *Spend money*, *Receive money*, or *Add it to the books* on a statement row.

- **Bank accounts** (Banking → Bank Accounts) are cash and bank accounts, each linked to one ledger account: an active, postable asset that is not Accounts Receivable or a control account. New companies get 1010 Cash on Hand and 1020 Bank Account. The ledger account can't be changed; an account with history is deactivated, not removed.
- **Spend or receive money** (Spend money / Receive money on a bank account) records money that has no bill, invoice or statement row behind it: a cash purchase, a bank fee, interest, drawings, money the owner puts in.
  - Enter the date, a description, an optional reference, and one or more lines of account, amount and note. Several lines split one payment over several accounts.
  - It posts one ordinary journal entry at once: money out is Dr each line's account / Cr the bank account for the total; money in is the other way round. You land on the entry. To correct a mistake, reverse it there (*Correct this entry*).
  - **Accounts:** any active, postable account except a control account, the bank account itself, Accounts Receivable and Accounts Payable. Customer and supplier money goes through payments, so receivables and payables only ever move there. Another bank account records a transfer.
  - **No tax is recorded.** A purchase with tax to reclaim is entered as a bill, so the tax report stays complete.
  - **Foreign bank account:** amounts are typed in the account's currency and booked in the base currency at the exchange rate table's rate on the date (a missing rate is refused, naming the rate to add). With several lines the rounding cent goes to the largest one. A transfer to an account kept in a different currency needs both amounts, so it goes through a journal entry.
  - When the bank statement is imported later, the row is suggested as a match for this entry like any other.
- **Import a statement** (Import statement on a bank account): choose the file from your online banking, check the preview, import. Three kinds of file are read, told apart by their content (not their name):
  - **OFX / QFX** (banks often call it "Money" or "Quicken"; versions 1 and 2, bank and credit card statements). Needs no setup. The page shows the account, currency, period and closing balance the file states. A file in another currency than the bank account is refused; a file for another account number only gets a warning. A file with several accounts is refused: download one account at a time.
  - **QIF.** The file doesn't say how its dates and numbers are written, so you confirm the date order (the page warns when both day/month orders fit) and the decimal mark. Only the bank, cash and card sections are read; categories and investment transactions are left out.
  - **CSV.** You say which column is which. Comma, semicolon or tab separated; dates as DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD or DD MMM YYYY; one signed amount column or separate money in / money out columns; decimal point or comma. Currency symbols, thousands separators, bracketed negatives and CR / DR are read.
  - The CSV mapping is remembered for the account.
  - Files that are not UTF-8 are read as Windows-1252, so accents in old bank files survive.
  - **Duplicates are skipped:** a row with the same date, amount, description and reference as one already imported is left out, so overlapping files are fine. Two identical rows in one file both import. The check is on what the row says, not on the bank's transaction id, so the same period imported once as CSV and once as OFX can come in twice when the two files describe a payment differently: keep to one format per account.
  - One row that can't be read stops the whole import. Up to 1 MB and 5,000 rows per file.
- **Match the rows.** Each row is matched to one entry in the books of the same amount and direction on that account.
  - **Suggestions:** an unmatched entry of the same amount dated from 7 days before to 3 days after the row. If several fit, the one whose number or reference the bank quotes wins; otherwise you choose. Accept them one by one or all at once; nothing is matched silently.
  - **Not in the books yet?** *Add it to the books* posts a one-line entry on the row's date (Dr the account you pick / Cr bank for money out, the other way round for money in): bank fees, interest, drawings, or a transfer to another bank account. *Receive payment* and *Pay supplier* open the normal payment forms with the date, amount and account filled in, and match the row when you save, so receivables and payables only ever move through payments.
  - A row can be **ignored** (the bank listed it twice, for example).
  - One row matches one entry. A single deposit covering several payments is reconciled by ticking those entries by hand.
- **Reconcile** (Reconcile on a bank account), one statement at a time.
  - Enter the statement's end date and closing balance. The opening balance is the last reconciliation's closing balance (zero the first time); it isn't typed.
  - Tick every entry the statement shows. *Tick matched to the statement* ticks the entries matched to imported rows; it also works with no import at all, ticking by hand.
  - **Finish** is allowed only when opening balance + ticked money in − ticked money out equals the closing balance, to the cent. After that the reconciliation and its ticks are locked. An entry is cleared once, ever.
  - Only the **latest** reconciliation of an account can be reopened, by an owner or accountant. One in progress can be discarded.
  - **Voids:** a voided payment's reversing entry is its own line. If the original never cleared, the two cancel and are ticked together; if it already cleared, the reversal stays outstanding until the bank shows it.
- **Reconciliation report** (a finished reconciliation, also as CSV): statement balance + deposits not yet on the statement − payments not yet on it = the balance in the books on that date. It is rebuilt as of the statement, so later reconciliations don't change an old report.
- Journal entries show **Reconciled** on cleared bank lines, and the dashboard says when statement rows are waiting for review.
- Database triggers (`drizzle/0015_banking_triggers.sql`) enforce the same rules, even for raw SQL.
