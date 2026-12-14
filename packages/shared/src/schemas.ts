import { z } from 'zod';
import { MOBILE_PATTERN, normalizePhone, passwordError, PLANS, slugError } from './accounts';
import { openHoursErrors } from './open-hours';
import { COLOR_MODES, LAYOUTS, MAX_FILE_BYTES, PAPER_SIZES, SHOP_USER_ROLES, SIDES } from './enums';
import { ID_DOCS, quadError } from './id-card';
import { PRICED_LAYOUTS } from './layouts';

export const createOrderSchema = z.object({
  shopSlug: z.string().min(1).max(64),
  customerPhone: z.string().regex(/^[0-9+ ]{7,15}$/).optional(),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const ACCEPTED_UPLOAD_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif'] as const;

export const uploadUrlSchema = z.object({
  fileName: z.string().min(1).max(200),
  contentType: z.enum(ACCEPTED_UPLOAD_TYPES),
  size: z.number().int().positive().max(MAX_FILE_BYTES, 'Files can be up to 25 MB.'),
});
export type UploadUrlInput = z.infer<typeof uploadUrlSchema>;

const point = z.tuple([z.number().min(-0.01).max(1.01), z.number().min(-0.01).max(1.01)]);
const quad = z.tuple([point, point, point, point]).superRefine((q, ctx) => {
  const err = quadError(q);
  if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
});
const idPhoto = z.object({
  fileName: z.string().min(1).max(200),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/heic', 'image/heif']),
  size: z.number().int().positive().max(MAX_FILE_BYTES, 'Photos can be up to 25 MB.'),
  corners: quad,
});
/** An ID card copy: two photos (front, back) and where the document is in each. */
export const idCardSchema = z.object({
  doc: z.enum(ID_DOCS),
  front: idPhoto,
  back: idPhoto,
  paperSize: z.enum(PAPER_SIZES).default('A4'),
  colorMode: z.enum(COLOR_MODES).default('bw'),
});
export type IdCardInput = z.infer<typeof idCardSchema>;

export const registerFileSchema = z.object({
  fileId: z.string().uuid(),
});
export type RegisterFileInput = z.infer<typeof registerFileSchema>;

export const updateFileOptionsSchema = z
  .object({
    copies: z.number().int().min(1).max(100),
    colorMode: z.enum(COLOR_MODES),
    sides: z.enum(SIDES),
    pageRange: z.string().max(100).nullable(),
    paperSize: z.enum(PAPER_SIZES),
    layout: z.enum(LAYOUTS),
    /** Mixed colour: these pages in colour, the rest B/W. Null goes back to one colour for every page. */
    colorPages: z.string().max(200).nullable(),
    /** Photos on the page for passport (4, 8, 12, 25) and two-up/four-up (2, 4) layouts. */
    perPage: z.number().int().min(1).max(50).nullable(),
  })
  .partial();
export type UpdateFileOptionsInput = z.infer<typeof updateFileOptionsSchema>;

export const loginSchema = z.object({
  phone: z.string().min(7).max(15),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const CHECKOUT_CHOICES = ['qr', 'counter', 'pickup'] as const;
export type CheckoutChoice = (typeof CHECKOUT_CHOICES)[number];

export const checkoutSchema = z.object({ choice: z.enum(CHECKOUT_CHOICES) });
export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const rejectPaymentSchema = z.object({ message: z.string().max(200).optional() });
export type RejectPaymentInput = z.infer<typeof rejectPaymentSchema>;

const dayHoursSchema = z.object({ open: z.string(), close: z.string() }).nullable();
export const openHoursSchema = z
  .object({ sun: dayHoursSchema, mon: dayHoursSchema, tue: dayHoursSchema, wed: dayHoursSchema, thu: dayHoursSchema, fri: dayHoursSchema, sat: dayHoursSchema })
  .partial()
  .superRefine((hours, ctx) => {
    for (const message of openHoursErrors(hours)) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  });

const rupeesPaisa = (max: number, label: string) =>
  z.number().int(`${label} must be in whole paisa.`).min(0, `${label} can't be negative.`).max(max, `${label} is too high.`);

export const shopSettingsSchema = z
  .object({
    isOpen: z.boolean(),
    name: z.string().trim().min(2, 'Enter the shop name.').max(80),
    /** The shop page address, /s/<slug>. Made from the name at sign-up; the owner can change it. */
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .superRefine((s, ctx) => {
        const err = slugError(s);
        if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }),
    address: z.string().trim().max(160),
    phone: z.string().trim().regex(/^[0-9+\- ]{0,20}$/, 'Use digits for the phone number.'),
    /** Null removes the schedule: the switch alone decides. */
    openHours: openHoursSchema.nullable(),
    allowPayAtPickup: z.boolean(),
    payAtPickupLimitPaisa: rupeesPaisa(500_000, 'The pay-at-pickup limit'),
  })
  .partial();
export type ShopSettingsInput = z.infer<typeof shopSettingsSchema>;

// Print agent protocol (types and helpers without zod live in agent.ts).
export const agentPairSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'The pairing code has 6 digits.'),
  deviceName: z.string().min(1).max(100),
  version: z.string().max(40).optional(),
});
export type AgentPairInput = z.infer<typeof agentPairSchema>;

export const agentStatusSchema = z.object({
  event: z.enum(['sent', 'printing', 'done', 'failed']),
  message: z.string().max(300).optional(),
  /** When it happened on the PC; status updates queued offline arrive later. */
  at: z.string().datetime().optional(),
  printer: z.string().max(200).optional(),
});
export type AgentStatusInput = z.infer<typeof agentStatusSchema>;

export const agentHeartbeatSchema = z.object({
  version: z.string().max(40).optional(),
  printers: z
    .array(
      z.object({
        name: z.string().max(200),
        isDefault: z.boolean().optional(),
        supportsDuplex: z.boolean().optional(),
        supportsColor: z.boolean().optional(),
        paperSizes: z.array(z.string().max(20)).max(50).optional(),
      }),
    )
    .max(50)
    .default([]),
  settings: z
    .object({ bwPrinter: z.string().max(200).nullable().optional(), colorPrinter: z.string().max(200).nullable().optional(), autoPrint: z.boolean().optional() })
    .default({}),
});
export type AgentHeartbeatInput = z.infer<typeof agentHeartbeatSchema>;


/** Reprint: optionally on a chosen printer ("Reprint on..."). */
export const reprintSchema = z
  .object({ agentId: z.string().uuid().optional(), printer: z.string().min(1).max(200).optional() })
  .refine((v) => !!v.agentId === !!v.printer, { message: 'Choose a PC and one of its printers, or neither.' })
  .default({});
export type ReprintInput = z.infer<typeof reprintSchema>;

export const printerRolesSchema = z.object({
  roles: z.record(z.string().min(1).max(200), z.enum(['bw', 'color', 'both', 'off'])).refine((r) => Object.keys(r).length <= 50, 'Too many printers.'),
});
export type PrinterRolesInput = z.infer<typeof printerRolesSchema>;

/** Per-page rates (A4, printed as is) and the minimum order. */
export const shopPricesSchema = z.object({
  minOrderPaisa: rupeesPaisa(100_000, 'The minimum order'),
  rules: z
    .array(
      z.object({
        colorMode: z.enum(['bw', 'color']),
        sides: z.enum(['single', 'double']),
        pricePerPagePaisa: rupeesPaisa(100_000, 'A page price').refine((v) => v > 0, 'A page price must be more than Rs 0.'),
      }),
    )
    .length(4, 'Set all four prices: B/W and colour, one side and both sides.')
    .refine((rules) => new Set(rules.map((r) => `${r.colorMode}:${r.sides}`)).size === 4, 'Each price can appear only once.'),
  /**
   * Prices per sheet for passport photo sheets and ID card copies, B/W and colour. Null turns
   * that option off for customers. Left out: unchanged.
   */
  layoutPrices: z
    .array(
      z.object({
        layout: z.enum(PRICED_LAYOUTS),
        colorMode: z.enum(['bw', 'color']),
        pricePerPagePaisa: rupeesPaisa(500_000, 'A sheet price').refine((v) => v > 0, 'A sheet price must be more than Rs 0.').nullable(),
      }),
    )
    .max(4)
    .refine((rules) => new Set(rules.map((r) => `${r.layout}:${r.colorMode}`)).size === rules.length, 'Each price can appear only once.')
    .optional(),
  /** Page prices for A3 and Legal; null turns that one off. Left out: unchanged. */
  sizeRules: z
    .array(
      z.object({
        paperSize: z.enum(['A3', 'Legal']),
        colorMode: z.enum(['bw', 'color']),
        sides: z.enum(['single', 'double']),
        pricePerPagePaisa: rupeesPaisa(100_000, 'A page price').refine((v) => v > 0, 'A page price must be more than Rs 0.').nullable(),
      }),
    )
    .max(8)
    .optional(),
});
export type ShopPricesInput = z.infer<typeof shopPricesSchema>;

export const qrCodeUpdateSchema = z
  .object({ label: z.string().trim().min(1, 'Name the wallet or bank.').max(40), enabled: z.boolean() })
  .partial();
export type QrCodeUpdateInput = z.infer<typeof qrCodeUpdateSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use dates like 2026-12-31.');
/** Reports: a date range in Kathmandu time, both ends included, grouped by day or month. */
export const reportQuerySchema = z
  .object({ from: isoDate, to: isoDate, group: z.enum(['day', 'month']).default('day') })
  .refine((q) => q.from <= q.to, 'The start date must be on or before the end date.')
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 400, 'Choose at most 400 days.');
export type ReportQuery = z.infer<typeof reportQuerySchema>;

/** A browser's Web Push subscription (PushSubscription.toJSON()), for one "ready" alert. */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'Push endpoints use https.'),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});
export type PushSubscribeInput = z.infer<typeof pushSubscribeSchema>;

/* ---------- Accounts: sign-up, passwords, shop logins ---------- */

const mobile = z
  .string()
  .transform(normalizePhone)
  .refine((p) => MOBILE_PATTERN.test(p), 'Use a 10-digit mobile number starting with 9.');
const personName = z.string().trim().min(1, 'Enter a name.').max(60);
const newPassword = z.string().superRefine((p, ctx) => {
  const err = passwordError(p);
  if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
});

/** Public sign-up: a new shop and its owner. The shop waits for an admin to approve it. */
export const signupSchema = z
  .object({
    shopName: z.string().trim().min(2, 'Enter the shop name.').max(80),
    address: z.string().trim().min(3, 'Enter the shop address.').max(200),
    ownerName: personName,
    phone: mobile,
    password: newPassword,
    acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Accept the terms to sign up.' }) }),
  })
  .superRefine((v, ctx) => {
    if (v.password.includes(v.phone)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'Do not use your phone number in the password.' });
  });
export type SignupInput = z.infer<typeof signupSchema>;

export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1, 'Enter your current password.').max(200), newPassword })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ['newPassword'], message: 'Choose a password different from the current one.' });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** A new login for a shop (by its owner or an admin). The password is generated and shown once. */
export const shopUserCreateSchema = z.object({ phone: mobile, name: personName, role: z.enum(SHOP_USER_ROLES).default('staff') });
export type ShopUserCreateInput = z.infer<typeof shopUserCreateSchema>;

export const shopUserUpdateSchema = z
  .object({ name: personName, role: z.enum(SHOP_USER_ROLES), disabled: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');
export type ShopUserUpdateInput = z.infer<typeof shopUserUpdateSchema>;

/* ---------- Admin ---------- */

export const adminLoginSchema = z.object({ email: z.string().trim().toLowerCase().email('Enter your email.').max(200), password: z.string().min(1).max(200) });
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

export const adminCreateSchema = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email.').max(200), name: personName });
export type AdminCreateInput = z.infer<typeof adminCreateSchema>;

export const ADMIN_SHOP_ACTIONS = ['approve', 'reject', 'suspend', 'reactivate'] as const;
export type AdminShopAction = (typeof ADMIN_SHOP_ACTIONS)[number];

/** Approve or reject a sign-up; suspend or reactivate a shop. Rejecting and suspending need a reason the owner will see. */
export const adminShopStatusSchema = z
  .object({ action: z.enum(ADMIN_SHOP_ACTIONS), reason: z.string().trim().max(300).optional() })
  .refine((v) => !['reject', 'suspend'].includes(v.action) || (v.reason?.length ?? 0) >= 3, {
    path: ['reason'],
    message: 'Give a reason; the owner sees it when they try to log in.',
  });
export type AdminShopStatusInput = z.infer<typeof adminShopStatusSchema>;

export const adminShopUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .superRefine((s, ctx) => {
        const err = slugError(s);
        if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }),
    address: z.string().trim().max(200),
    phone: z.string().trim().max(30),
    plan: z.enum(PLANS),
    planExpiresAt: isoDate.nullable(),
    adminNotes: z.string().max(5000),
  })
  .partial();
export type AdminShopUpdateInput = z.infer<typeof adminShopUpdateSchema>;

export const adminShopListSchema = z.object({
  status: z.enum(['pending', 'active', 'suspended', 'rejected', 'all']).default('all'),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type AdminShopListQuery = z.infer<typeof adminShopListSchema>;

export const auditQuerySchema = z.object({
  shopId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;
