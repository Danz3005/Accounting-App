// The currencies a company can use (ISO 4217). Amounts in every currency are
// kept to 2 decimals in this app.

export const CURRENCIES: Record<string, string> = {
  AED: "UAE dirham",
  ARS: "Argentine peso",
  AUD: "Australian dollar",
  BDT: "Bangladeshi taka",
  BGN: "Bulgarian lev",
  BRL: "Brazilian real",
  CAD: "Canadian dollar",
  CHF: "Swiss franc",
  CLP: "Chilean peso",
  CNY: "Chinese yuan",
  COP: "Colombian peso",
  CZK: "Czech koruna",
  DKK: "Danish krone",
  EGP: "Egyptian pound",
  EUR: "Euro",
  GBP: "Pound sterling",
  GHS: "Ghanaian cedi",
  HKD: "Hong Kong dollar",
  HUF: "Hungarian forint",
  IDR: "Indonesian rupiah",
  ILS: "Israeli shekel",
  INR: "Indian rupee",
  JPY: "Japanese yen",
  KES: "Kenyan shilling",
  KRW: "South Korean won",
  MAD: "Moroccan dirham",
  MXN: "Mexican peso",
  MYR: "Malaysian ringgit",
  NGN: "Nigerian naira",
  NOK: "Norwegian krone",
  NZD: "New Zealand dollar",
  PEN: "Peruvian sol",
  PHP: "Philippine peso",
  PKR: "Pakistani rupee",
  PLN: "Polish zloty",
  QAR: "Qatari riyal",
  RON: "Romanian leu",
  SAR: "Saudi riyal",
  SEK: "Swedish krona",
  SGD: "Singapore dollar",
  THB: "Thai baht",
  TRY: "Turkish lira",
  TWD: "New Taiwan dollar",
  UAH: "Ukrainian hryvnia",
  USD: "US dollar",
  VND: "Vietnamese dong",
  ZAR: "South African rand",
};

export function isCurrencyCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}

export function currencyLabel(code: string): string {
  return CURRENCIES[code] ? `${code} · ${CURRENCIES[code]}` : code;
}
