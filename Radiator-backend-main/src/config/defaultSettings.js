// Default application settings — seeded into the `settings` collection on first boot.
// Company identity / contact / workers start blank so each new client is white-label;
// the radiator-domain catalog, prices, and labels ship as an editable starting template.
// Every client fills these in via the Settings page (PUT /settings). Nothing here should
// be referenced directly by
// business logic — always read through settings.dao.js.

export const defaultSettings = {
  // `_id` is assigned per-client (the clientId) by settings.dao.js — not stored here.

  // Mirrors clients.businessType so the frontend learns the tenant's vertical
  // from GET /settings. Set at provisioning; super-admin-owned (updateSettings
  // strips it from client submissions). Missing ⇒ "radiator".
  businessType: "radiator",

  company: {
    name: "",
    address: "",
    phone1: "",
    phone2: "",
    upiId: "",
    upiDisplay: "",
    logoUrl: "",
    qrUrl: "",
    loginBgUrl: "",
    signatureUrl: "",
  },

  // Short rotating lines shown over the login background (client-editable).
  loginHighlights: [
    "Billing, expenses & bonuses in one place",
    "Every payment, tracked",
    "Your workshop, organized",
  ],

  // primaryColor drives the app theme (--primary) and PDF headers;
  // accentColor drives the login button and highlights (--accentColor).
  branding: {
    primaryColor: "#2264E5",
    accentColor: "#f47f6b",
    loginTextColor: "#FFFFFF",
  },

  catalog: {
    productTypes: [
      { label: "BS-II", value: "bs2" },
      { label: "BS-III", value: "bs3" },
      { label: "BS-IV", value: "bs4" },
      { label: "BS-VI", value: "bs6" },
    ],
    serviceTypes: [
      { label: "Service", value: "service" },
      { label: "New Radiator", value: "new" },
      { label: "Tank", value: "tank" },
      { label: "Cover", value: "cover" },
      { label: "Other", value: "other", requiresComment: true },
    ],
    priceMatrix: {
      bs2: { service: 1950, new: 9800, tank: 2500, cover: 800 },
      bs3: { service: 2100, new: 12000, tank: 2500, cover: 800 },
      bs4: { service: 2250, new: 13500, tank: 2500, cover: 800 },
      bs6: { service: 3000, new: 20000, tank: 2500, cover: 800 },
    },
  },

  labour: [],

  // Mechanic names — configured here and used as the source for the mechanic
  // dropdown in the bill form and all mechanic filters.
  mechanics: [],

  // Bonus configuration. Percentages of each service line's price.
  // mechanic: settled yearly (year window starts at yearStartMonth, 4 = April).
  // labour: settled daily, the bill's bonus is split equally among its workers.
  // Either role can instead be a fixed ₹ per bill: mode "amount" + amount (labour's amount is split among the workers).
  bonus: {
    mechanic: {
      // Rupees only: "line" = a fixed ₹ per service line from amountMatrix (defaultAmount for anything not in the
      // grid), "amount" = a fixed ₹ per bill.
      mode: "line",
      amount: 0,
      amountMatrix: {
        bs2: { service: 0, new: 0, tank: 0, cover: 0 },
        bs3: { service: 0, new: 0, tank: 0, cover: 0 },
        bs4: { service: 0, new: 0, tank: 0, cover: 0 },
        bs6: { service: 0, new: 0, tank: 0, cover: 0 },
      },
      defaultAmount: 0,
      yearStartMonth: 4,
    },
    labour: {
      // Rupees only: "line" = a fixed ₹ per service line from amountMatrix (defaultAmount for anything not in the
      // grid), "amount" = a fixed ₹ per bill.
      mode: "line",
      amount: 0,
      amountMatrix: {
        bs2: { service: 0, new: 0, tank: 0, cover: 0 },
        bs3: { service: 0, new: 0, tank: 0, cover: 0 },
        bs4: { service: 0, new: 0, tank: 0, cover: 0 },
        bs6: { service: 0, new: 0, tank: 0, cover: 0 },
      },
      defaultAmount: 0,
    },
  },

  // Automobile-vertical configuration. Only read when businessType is
  // "automobile"; radiator tenants never touch this block.
  automobile: {
    units: ["pcs", "set", "L", "kg", "hrs"],
    // Parts catalog: picking a part in the bill form auto-fills unit + rate.
    // [{ label: "Engine Oil 15W40", value: "engine-oil-15w40", unit: "L", rate: 450 }]
    parts: [],
    // A fixed ₹ per bill for each role (rupees only).
    bonus: { mechanicAmount: 0, labourAmount: 0, yearStartMonth: 4 },
    labels: {
      vehicleNo: "Vehicle Number",
      customer: "Customer Name",
      agent: "Mechanic",
      worker: "Labour",
    },
    invoice: {
      billTitle: "CASH / CREDIT BILL",
      footerNote: "Thank you for your business",
      showQr: false,
      showSignature: false,
    },
  },

  // Salary Management configuration. Applies to every tenant regardless of
  // businessType — employee base salary/attendance are unrelated to billing.
  salary: {
    payCycle: "monthly",
    // "allDays": workingDays = every calendar day in the period.
    // "excludeWeeklyOff": workingDays excludes weeklyOffDay (0=Sun..6=Sat).
    workingDayRule: "allDays",
    weeklyOffDay: 0,
    payslip: {
      title: "SALARY SLIP",
      footerNote: "",
    },
  },

  // Engineering-works vertical (turbo / air-compressor service). Only read when
  // businessType is "engineering". Item prices are per BS model: a number
  // (0 allowed) means offered for that model; null means not offered, so the
  // item is hidden for that model in the service form.
  engineering: {
    bsModels: [
      { label: "BS-3", value: "bs3" },
      { label: "BS-4", value: "bs4" },
      { label: "BS-6", value: "bs6" },
    ],
    serviceTypes: [
      {
        label: "Turbo",
        value: "turbo",
        items: [
          { label: "Hold set", value: "hold-set", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Tel", value: "tel", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "O-ring kit change", value: "o-ring-kit-change", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Lathe work", value: "lathe-work", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Shaft polish", value: "shaft-polish", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "O-rings / rings alteration", value: "rings-alteration", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Packing set", value: "packing-set", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Labour bill", value: "labour-bill", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Other", value: "other", prices: { bs3: 0, bs4: 0, bs6: 0 }, requiresComment: true },
        ],
      },
      {
        label: "Air Compressor",
        value: "compressor",
        items: [
          { label: "Kit", value: "kit", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Labour", value: "labour", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Piston", value: "piston", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Rings", value: "rings", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Lathe work", value: "lathe-work", prices: { bs3: 0, bs4: 0, bs6: 0 } },
          { label: "Block bush change", value: "block-bush-change", prices: { bs3: 0, bs4: 0, bs6: null } },
          { label: "Sleeve fixing", value: "sleeve-fixing", prices: { bs3: null, bs4: null, bs6: 0 } },
          { label: "Water type", value: "water-type", prices: { bs3: null, bs4: null, bs6: 0 } },
          { label: "Bold type", value: "bold-type", prices: { bs3: null, bs4: null, bs6: 0 } },
          { label: "Other", value: "other", prices: { bs3: 0, bs4: 0, bs6: 0 }, requiresComment: true },
        ],
      },
      {
        label: "Other",
        value: "other",
        items: [
          { label: "Other", value: "other", prices: { bs3: 0, bs4: 0, bs6: 0 }, requiresComment: true },
        ],
      },
    ],
    // Quick-add chips on the service form: [{ type: "turbo", item: "o-ring-kit-change" }]
    quickAdd: [],
    // First bill number for a tenant continuing from a paper bill book.
    billStartNumber: 1,
    // Month (1-12) the financial year starts in. Drives the dashboard "This FY" range and its default start date.
    // Existing tenants without it fall back to 4 (April) in the frontend.
    fyStartMonth: 4,
    // Mechanic bonus: a fixed ₹ per bill, paid in proportion to the amount collected (engbonus.dao.js).
    bonus: { mechanicAmount: 0 },
    // GST rates a GST bill starts with (each bill can still change its CGST / SGST amounts).
    gst: { cgstRate: 9, sgstRate: 9 },
    invoice: {
      billTitle: "CASH / CREDIT BILL",
      footerNote: "Thank you for your business",
      showQr: false,
      showSignature: false,
      gstNo: "", // printed under the company address
      ownerName: "", // printed as "Prop: <name>" under the company name when showOwner is on
      showOwner: false,
      titleSize: "medium", // company-name size on the bill: small | medium | large
    },
  },

  // Tyre-dealer vertical (delivery challans). Only read when businessType is "tyre".
  // Catalog is brand → model/size, each model with a default rate the challan form fills in (still editable per
  // line). No BS-model matrix. Inventory counts stock per brand+model ("<brand>:<model>").
  tyre: {
    // [{ label: "MRF", value: "mrf", models: [{ label: "10.00-20 Steel Muscle", value: "10-00-20-steel-muscle", rate: 24250 }] }]
    brands: [],
    defaultTubeType: "tube",
    // First D.C. number for a tenant continuing from a paper challan book.
    billStartNumber: 1,
    // Flat % (or fixed ₹ per challan when mode is "amount") of the TYRE amount — installment interest is excluded —
    // payable in proportion to the amount collected. Labour's share is split equally among the challan's workers.
    bonus: {
      mechanicMode: "percent",
      mechanicPercent: 0,
      mechanicAmount: 0,
      labourMode: "percent",
      labourPercent: 0,
      labourAmount: 0,
      yearStartMonth: 4,
    },
    labels: {
      vehicleNo: "Vehicle Number",
      customer: "Customer Name",
      agent: "Mechanic",
      worker: "Labour",
    },
    invoice: {
      billTitle: "DELIVERY CHALLAN",
      subtitle: "Goods delivered. Not a tax invoice (no GST).",
      footerNote: "Goods received in good condition",
      showQr: false,
      showSignature: false,
    },
  },

  labels: {
    vehicleNo: "Truck Number",
    party: "Lorry Address",
    agent: "Mechanic Name",
    product: "Radiator Model",
    worker: "Labour Name",
  },

  invoice: {
    billTitle: "CASH / CREDIT BILL",
    footerNote: "Thank you for your business",
    showQr: false,
    showSignature: false,
  },

  // WhatsApp (tenant switches only; the account and its secrets live in whatsapp_accounts, super-admin owned).
  // Only used once the super admin has enabled WhatsApp for the company.
  whatsapp: {
    billDefaultTick: false,
    receipt: false,
    receiptPdf: false,
    ownerSummary: false,
    ownerPhone: "",
    summaryTime: "20:00",
  },
};
