import type { AccountType } from "@/db/schema";

/** A small, general-purpose chart of accounts. Header accounts group the rest. */
export const STARTER_CHART: Array<{
  code: string;
  name: string;
  type: AccountType;
  header?: boolean;
  parent?: string;
}> = [
  { code: "1000", name: "Assets", type: "asset", header: true },
  { code: "1010", name: "Cash on Hand", type: "asset", parent: "1000" },
  { code: "1020", name: "Bank Account", type: "asset", parent: "1000" },
  { code: "1100", name: "Accounts Receivable", type: "asset", parent: "1000" },
  { code: "1200", name: "Inventory", type: "asset", parent: "1000" },
  { code: "1500", name: "Equipment", type: "asset", parent: "1000" },
  { code: "1510", name: "Accumulated Depreciation", type: "asset", parent: "1000" },

  { code: "2000", name: "Liabilities", type: "liability", header: true },
  { code: "2010", name: "Accounts Payable", type: "liability", parent: "2000" },
  { code: "2100", name: "Taxes Payable", type: "liability", parent: "2000" },
  { code: "2500", name: "Loans Payable", type: "liability", parent: "2000" },

  { code: "3000", name: "Equity", type: "equity", header: true },
  { code: "3010", name: "Owner's Capital", type: "equity", parent: "3000" },
  { code: "3020", name: "Owner's Drawings", type: "equity", parent: "3000" },
  { code: "3900", name: "Retained Earnings", type: "equity", parent: "3000" },
  { code: "3990", name: "Opening Balance Equity", type: "equity", parent: "3000" },

  { code: "4000", name: "Income", type: "income", header: true },
  { code: "4010", name: "Sales Revenue", type: "income", parent: "4000" },
  { code: "4020", name: "Service Revenue", type: "income", parent: "4000" },
  { code: "4900", name: "Other Income", type: "income", parent: "4000" },

  { code: "5000", name: "Expenses", type: "expense", header: true },
  { code: "5010", name: "Cost of Goods Sold", type: "expense", parent: "5000" },
  { code: "5020", name: "Inventory Adjustments", type: "expense", parent: "5000" },
  { code: "5100", name: "Rent Expense", type: "expense", parent: "5000" },
  { code: "5200", name: "Salaries and Wages", type: "expense", parent: "5000" },
  { code: "5300", name: "Utilities", type: "expense", parent: "5000" },
  { code: "5400", name: "Office Supplies", type: "expense", parent: "5000" },
  { code: "5500", name: "Depreciation Expense", type: "expense", parent: "5000" },
  { code: "5900", name: "Bank Fees", type: "expense", parent: "5000" },
];
