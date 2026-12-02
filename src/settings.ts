/**
 * Settings of the Mayar plugin: the schema the EmDash admin renders, and how a ProviderRuntime's settings are read.
 *
 * Secrets (API key, webhook token) come from Worker secrets first (`MAYAR_API_KEY`, `MAYAR_WEBHOOK_TOKEN`), with the
 * encrypted EmDash setting of the same name as the fallback. Non-secret settings come from the admin form, then from
 * the options passed to `niagaPaymentMayar()` in astro.config, then from the defaults below.
 */
import type { ProviderRuntime } from "emdash-niaga-commerce-contracts";

export type MayarMode = "sandbox" | "production";

/** Mayar pricing plan. It sets the admin (platform) fee in the estimate table: 1.5 %, 1 % or 0 % on invoices. */
export type MayarPlan = "starter" | "business" | "enterprise";

/** Mayar Headless API v2. The sandbox moved from api.mayar.club (no longer resolves) to api.mayar.io. */
export const MAYAR_BASE_URL: Readonly<Record<MayarMode, string>> = {
	production: "https://api.mayar.id/hl/v2",
	sandbox: "https://api.mayar.io/hl/v2",
};

export interface MayarSettings {
	mode: MayarMode;
	/**
	 * Prefix of every invoice description, followed by the order code: `faraqueen-order:FQ-261130-Q349 ...`. Needed when
	 * one Mayar account serves several apps behind a webhook router that routes on it. Empty on a dedicated account.
	 */
	descriptionMarker: string;
	feePlan: MayarPlan;
	/** Mayar requires an email on every invoice. Buyers without one get `<phone digits>@<this domain>`. */
	fallbackEmailDomain?: string;
	/** Replaces the mode's base URL. Only for a Mayar test host or a proxy. */
	apiBaseUrl?: string;
}

/** Options for `niagaPaymentMayar()` in astro.config. The admin form overrides them per site. */
export type MayarSettingsInput = Partial<MayarSettings>;

export const MAYAR_DEFAULT_SETTINGS: MayarSettings = { mode: "sandbox", descriptionMarker: "", feePlan: "starter" };

/** Same shape as EmDash 1.7 `SettingField`, so the schema is plain data and this module needs no EmDash import. */
export type MayarSettingField =
	| { type: "secret"; label: string; description?: string }
	| { type: "string"; label: string; description?: string; default?: string }
	| { type: "url"; label: string; description?: string; default?: string; placeholder?: string }
	| { type: "select"; label: string; description?: string; options: { value: string; label: string }[]; default?: string };

/** The EmDash admin settings form (`admin.settingsSchema`). Secret fields are stored encrypted by EmDash. */
export const MAYAR_SETTINGS_SCHEMA = {
	apiKey: {
		type: "secret",
		label: "Mayar API key",
		description:
			"Mayar dashboard > Integration > API Key, with Read & Write access. A Worker secret named MAYAR_API_KEY takes precedence over this field.",
	},
	webhookToken: {
		type: "secret",
		label: "Webhook callback token",
		description:
			"The callback token from Mayar's webhook settings. Webhooks without it are refused. A Worker secret named MAYAR_WEBHOOK_TOKEN takes precedence.",
	},
	mode: {
		type: "select",
		label: "Mode",
		description: "Sandbox uses api.mayar.io and a sandbox key from web.mayar.io. Production moves real money.",
		options: [
			{ value: "sandbox", label: "Sandbox" },
			{ value: "production", label: "Production" },
		],
		default: "sandbox",
	},
	descriptionMarker: {
		type: "string",
		label: "Invoice description marker",
		description:
			"Only for a Mayar account shared by several apps behind a webhook router (for example \"faraqueen-order:\"). Every invoice description starts with it plus the order code. Leave empty on a dedicated account.",
		default: "",
	},
	feePlan: {
		type: "select",
		label: "Mayar plan (for fee estimates)",
		description: "Sets the platform fee used in estimates until Mayar reports the actual fee.",
		options: [
			{ value: "starter", label: "Starter (1.5 %)" },
			{ value: "business", label: "Business (1 %)" },
			{ value: "enterprise", label: "Enterprise (0 %)" },
		],
		default: "starter",
	},
	fallbackEmailDomain: {
		type: "string",
		label: "Email domain for buyers without email",
		description: "Mayar needs an email on every invoice. Buyers who gave none get <phone>@<this domain>. Default: buyer.<store host>.",
		default: "",
	},
	apiBaseUrl: {
		type: "url",
		label: "API base URL override",
		description: "Leave empty. Only for a Mayar test host or a proxy.",
		default: "",
		placeholder: "https://api.mayar.io/hl/v2",
	},
} satisfies Record<string, MayarSettingField>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function mode(v: unknown): MayarMode | undefined {
	const s = str(v)?.toLowerCase();
	if (s === "production" || s === "live") return "production";
	if (s === "sandbox" || s === "test") return "sandbox";
	return undefined;
}

function plan(v: unknown): MayarPlan | undefined {
	const s = str(v)?.toLowerCase();
	return s === "starter" || s === "business" || s === "enterprise" ? s : undefined;
}

/** Effective settings: runtime settings (admin form), then the astro.config options, then the defaults. */
export function readSettings(rt: Pick<ProviderRuntime, "settings">, defaults: MayarSettingsInput = {}): MayarSettings {
	const s = rt.settings;
	const out: MayarSettings = {
		mode: mode(s.mode) ?? defaults.mode ?? MAYAR_DEFAULT_SETTINGS.mode,
		descriptionMarker: str(s.descriptionMarker) ?? str(defaults.descriptionMarker) ?? "",
		feePlan: plan(s.feePlan) ?? defaults.feePlan ?? MAYAR_DEFAULT_SETTINGS.feePlan,
	};
	const email = str(s.fallbackEmailDomain) ?? str(defaults.fallbackEmailDomain);
	if (email) out.fallbackEmailDomain = email.replace(/^@/, "");
	const base = str(s.apiBaseUrl) ?? str(defaults.apiBaseUrl);
	if (base) out.apiBaseUrl = base.replace(/\/+$/, "");
	return out;
}

export const baseUrlFor = (s: MayarSettings): string => s.apiBaseUrl ?? MAYAR_BASE_URL[s.mode];

/**
 * Builds the `credentials` and `settings` of a ProviderRuntime from a Worker env and the plugin's stored settings,
 * with Worker secrets winning. Core can use it, or apply the same rule generically through `credentialFields[].env`.
 */
export function resolveMayarRuntimeConfig(input: {
	env?: Record<string, unknown>;
	settings?: Record<string, unknown>;
}): { credentials: Record<string, string>; settings: Record<string, unknown> } {
	const env = input.env ?? {};
	const stored = input.settings ?? {};
	const credentials: Record<string, string> = {};
	const apiKey = str(env.MAYAR_API_KEY) ?? str(stored.apiKey);
	const webhookToken = str(env.MAYAR_WEBHOOK_TOKEN) ?? str(stored.webhookToken);
	if (apiKey) credentials.apiKey = apiKey;
	if (webhookToken) credentials.webhookToken = webhookToken;
	const settings: Record<string, unknown> = {};
	for (const key of ["mode", "descriptionMarker", "feePlan", "fallbackEmailDomain", "apiBaseUrl"] as const) {
		if (stored[key] !== undefined && stored[key] !== "") settings[key] = stored[key];
	}
	return { credentials, settings };
}
