/**
 * EmDash runtime entry (`emdash-niaga-payment-mayar/runtime`). EmDash calls `createPlugin(options)` with the options
 * from astro.config. It registers the provider into the commerce registry that core reads (EmDash has no hook a plugin
 * could define for another plugin) and returns the native plugin with its settings page.
 */
import { definePlugin } from "emdash";
import { registerPaymentProvider } from "emdash-niaga-commerce-contracts";
import { MAYAR_PLUGIN_DESCRIPTION, MAYAR_PLUGIN_ID, MAYAR_PLUGIN_NAME, MAYAR_PLUGIN_VERSION, type NiagaPaymentMayarOptions } from "./descriptor.js";
import { createMayarProvider } from "./provider.js";
import { MAYAR_SETTINGS_SCHEMA } from "./settings.js";

export function createPlugin(options: NiagaPaymentMayarOptions = {}) {
	// override: EmDash may build the plugin again in the same isolate (dev reloads); the newest options win.
	registerPaymentProvider(createMayarProvider({ defaults: options }), { override: true });
	return definePlugin({
		id: MAYAR_PLUGIN_ID,
		version: MAYAR_PLUGIN_VERSION,
		displayName: MAYAR_PLUGIN_NAME,
		description: MAYAR_PLUGIN_DESCRIPTION,
		capabilities: [],
		admin: { settingsSchema: MAYAR_SETTINGS_SCHEMA },
	});
}

export default createPlugin;
