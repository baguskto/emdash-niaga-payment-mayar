/**
 * The EmDash plugin descriptor, used in astro.config:
 *
 *   import { niagaPaymentMayar } from "emdash-niaga-payment-mayar";
 *   emdash({ plugins: [niagaPaymentMayar({ mode: "production" }), niagaCommerce()] })
 *
 * The descriptor is plain data, so astro.config never loads the provider code. EmDash imports the `runtime` entry
 * when the site starts; it registers the Mayar provider into the commerce registry.
 */
import { MAYAR_SETTINGS_SCHEMA, type MayarSettingsInput } from "./settings.js";

export const MAYAR_PLUGIN_ID = "niaga-payment-mayar";
export const MAYAR_PLUGIN_VERSION = "0.1.0";
export const MAYAR_PLUGIN_NAME = "Niaga Payments: Mayar";
export const MAYAR_PLUGIN_DESCRIPTION = "QRIS, virtual accounts and e-wallets through Mayar for Niaga commerce.";

/** Options in astro.config. Every one can be changed per site in the plugin's settings page, which wins. */
export type NiagaPaymentMayarOptions = Pick<MayarSettingsInput, "mode" | "descriptionMarker" | "feePlan" | "fallbackEmailDomain" | "apiBaseUrl">;

/** Structurally the same as EmDash 1.7's `PluginDescriptor` for a native plugin. */
export interface MayarPluginDescriptor {
	id: string;
	version: string;
	format: "native";
	entrypoint: string;
	displayName: string;
	description: string;
	options: NiagaPaymentMayarOptions;
	settingsSchema: typeof MAYAR_SETTINGS_SCHEMA;
}

export function niagaPaymentMayar(options: NiagaPaymentMayarOptions = {}): MayarPluginDescriptor {
	return {
		id: MAYAR_PLUGIN_ID,
		version: MAYAR_PLUGIN_VERSION,
		format: "native",
		entrypoint: "emdash-niaga-payment-mayar/runtime",
		displayName: MAYAR_PLUGIN_NAME,
		description: MAYAR_PLUGIN_DESCRIPTION,
		options,
		settingsSchema: MAYAR_SETTINGS_SCHEMA,
	};
}
