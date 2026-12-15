// The personal tax reliefs of a Malaysian resident individual, as the "Tax &
// Zakat" sheet of the CmPro workbook lists them (25 items, same numbers and
// limits). The workbook does not say which year of assessment its limits are
// for, and they change with every budget: check them against the current LHDN
// list before relying on the estimate, and change them here, in one place.
//
// Pure: shared by the server and the form in the browser.

interface ReliefBase {
  /** Stable key the typed value is saved under. Never reuse one for another relief. */
  key: string;
  /** The workbook's item number, 1 to 25. */
  item: number;
  label: string;
  /** Reliefs that share one limit (see RELIEF_POOLS). */
  pool?: keyof typeof RELIEF_POOLS;
  /** One of two ways to claim the same item: only the larger option counts. */
  option?: "a" | "b";
}

export type Relief =
  /** Given to everyone; nothing is typed. */
  | (ReliefBase & { kind: "fixed"; amount: string })
  /** What was spent, up to the limit. */
  | (ReliefBase & { kind: "amount"; limit: string })
  /** A fixed amount per child: the number of children is typed. */
  | (ReliefBase & { kind: "count"; each: string })
  /** A limit shared equally by everyone who claims it: the number of people claiming is typed. */
  | (ReliefBase & { kind: "share"; limit: string });

/** Limits that several reliefs share. */
export const RELIEF_POOLS = {
  /** Items 6 to 9: serious disease, fertility treatment, vaccination and medical examination together. */
  medical: { limit: "8000", label: "Items 6 to 9 together" },
} as const;

export const RELIEFS: readonly Relief[] = [
  { key: "self", item: 1, kind: "fixed", amount: "9000", label: "Individual (self)" },
  {
    key: "parents_medical",
    item: 2,
    option: "a",
    kind: "amount",
    limit: "5000",
    label: "Parents: medical treatment, special needs and carer expenses",
  },
  { key: "parent_mother", item: 2, option: "b", kind: "share", limit: "1500", label: "Parents: mother" },
  { key: "parent_father", item: 2, option: "b", kind: "share", limit: "1500", label: "Parents: father" },
  {
    key: "disabled_equipment",
    item: 3,
    kind: "amount",
    limit: "6000",
    label: "Basic supporting equipment for a disabled self, spouse, child or parent",
  },
  { key: "disabled_self", item: 4, kind: "amount", limit: "6000", label: "Disabled individual" },
  { key: "education_fees", item: 5, kind: "amount", limit: "7000", label: "Education fees (self)" },
  {
    key: "medical_serious",
    item: 6,
    pool: "medical",
    kind: "amount",
    limit: "8000",
    label: "Medical expenses for serious diseases (self, spouse or child)",
  },
  {
    key: "medical_fertility",
    item: 7,
    pool: "medical",
    kind: "amount",
    limit: "8000",
    label: "Fertility treatment (self or spouse)",
  },
  {
    key: "medical_vaccination",
    item: 8,
    pool: "medical",
    kind: "amount",
    limit: "1000",
    label: "Vaccination (self, spouse or child)",
  },
  {
    key: "medical_examination",
    item: 9,
    pool: "medical",
    kind: "amount",
    limit: "1000",
    label: "Full medical examination (self, spouse or child)",
  },
  {
    key: "lifestyle",
    item: 10,
    kind: "amount",
    limit: "2500",
    label: "Lifestyle: expenses for the use or benefit of self, spouse or child",
  },
  {
    key: "lifestyle_devices",
    item: 11,
    kind: "amount",
    limit: "2500",
    label: "Lifestyle: personal computer, smartphone or tablet, not for business use",
  },
  {
    key: "breastfeeding",
    item: 12,
    kind: "amount",
    limit: "1000",
    label: "Breastfeeding equipment, for a child aged 2 and below",
  },
  {
    key: "childcare",
    item: 13,
    kind: "amount",
    limit: "3000",
    label: "Fees of a registered nursery or kindergarten, for a child aged 6 and below",
  },
  { key: "sspn", item: 14, kind: "amount", limit: "8000", label: "Net savings in the National Education Savings Scheme (SSPN)" },
  { key: "spouse", item: 15, kind: "amount", limit: "4000", label: "Spouse, or alimony paid to a former wife" },
  { key: "disabled_spouse", item: 16, kind: "amount", limit: "5000", label: "Disabled spouse" },
  { key: "child_under_18", item: 17, kind: "count", each: "2000", label: "Child under 18" },
  {
    key: "child_studying_pre_degree",
    item: 18,
    kind: "count",
    each: "2000",
    label: "Child 18 and above, studying: matriculation, pre-degree or skills certificate",
  },
  { key: "child_studying_diploma", item: 18, kind: "count", each: "8000", label: "Child 18 and above, studying: diploma and above" },
  { key: "disabled_child", item: 19, kind: "count", each: "6000", label: "Disabled child: unmarried" },
  { key: "disabled_child_diploma", item: 19, kind: "count", each: "8000", label: "Disabled child: diploma and above" },
  { key: "life_insurance_epf", item: 20, kind: "amount", limit: "7000", label: "Life insurance and EPF (KWSP)" },
  { key: "prs", item: 21, kind: "amount", limit: "3000", label: "Private retirement scheme and deferred annuity (PRS)" },
  { key: "education_medical_insurance", item: 22, kind: "amount", limit: "3000", label: "Education and medical insurance" },
  { key: "socso", item: 23, kind: "amount", limit: "250", label: "Social security contributions (SOCSO / PERKESO)" },
  {
    key: "tourism",
    item: 24,
    kind: "amount",
    limit: "1000",
    label: "Accommodation at premises registered with the Commissioner of Tourism, and entrance fees to tourist attractions",
  },
  {
    key: "sports",
    item: 25,
    kind: "amount",
    limit: "500",
    label: "Sports: equipment, facility rental or entrance fees, competition registration fees",
  },
];

/** The most children or claimants one field takes. */
export const MAX_COUNT = 99;
