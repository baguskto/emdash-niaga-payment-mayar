import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { getPaymentProvider, isCompatible } from "emdash-niaga-commerce-contracts";
import { resetRegistry } from "emdash-niaga-commerce-contracts/testing";
import {
	MAYAR_CONTRACT_RANGE,
	MAYAR_PLUGIN_ID,
	MAYAR_PLUGIN_VERSION,
	MAYAR_SETTINGS_SCHEMA,
	MayarPaymentProvider,
	niagaPaymentMayar,
	readSettings,
	resolveMayarRuntimeConfig,
} from "../src/index.js";
import createPlugin from "../src/runtime.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string; exports: Record<string, unknown> };

beforeEach(() => resetRegistry());

describe("EmDash plugin descriptor", () => {
	it("is a native plugin whose entrypoint is this package's runtime export", () => {
		const d = niagaPaymentMayar({ mode: "production", descriptionMarker: "faraqueen-order:" });
		expect(d).toMatchObject({ id: "niaga-payment-mayar", version: pkg.version, format: "native", entrypoint: `${pkg.name}/runtime` });
		expect(d.options).toEqual({ mode: "production", descriptionMarker: "faraqueen-order:" });
		expect(pkg.exports["./runtime"]).toBeDefined();
		expect(MAYAR_PLUGIN_VERSION).toBe(pkg.version);
	});

	it("declares the settings form: API key and webhook token as secrets, mode, marker", () => {
		expect(Object.keys(MAYAR_SETTINGS_SCHEMA)).toEqual(["apiKey", "webhookToken", "mode", "descriptionMarker", "feePlan", "fallbackEmailDomain", "apiBaseUrl"]);
		expect(MAYAR_SETTINGS_SCHEMA.apiKey.type).toBe("secret");
		expect(MAYAR_SETTINGS_SCHEMA.webhookToken.type).toBe("secret");
		expect(MAYAR_SETTINGS_SCHEMA.mode.options.map((o) => o.value)).toEqual(["sandbox", "production"]);
		expect(MAYAR_SETTINGS_SCHEMA.mode.default).toBe("sandbox");
		expect(MAYAR_SETTINGS_SCHEMA.descriptionMarker.type).toBe("string");
	});
});

describe("EmDash runtime entry (real emdash 1.7 definePlugin)", () => {
	it("registers the Mayar provider into the commerce registry and returns a resolved native plugin", () => {
		const plugin = createPlugin({ descriptionMarker: "faraqueen-order:" });
		expect(plugin).toMatchObject({ id: MAYAR_PLUGIN_ID, version: pkg.version, capabilities: [] });
		expect(plugin.admin.settingsSchema).toEqual(MAYAR_SETTINGS_SCHEMA);
		const provider = getPaymentProvider("mayar");
		expect(provider).toBeInstanceOf(MayarPaymentProvider);
		expect((provider as MayarPaymentProvider).settings({ settings: {} }).descriptionMarker).toBe("faraqueen-order:");
	});

	it("can be created twice in one isolate (dev reloads): the newest options win", () => {
		createPlugin({ feePlan: "starter" });
		createPlugin({ feePlan: "business" });
		expect((getPaymentProvider("mayar") as MayarPaymentProvider).settings({ settings: {} }).feePlan).toBe("business");
	});

	it("declares the contract version it was written for, and it matches the installed contracts", () => {
		expect(MAYAR_CONTRACT_RANGE).toBe("^0.1.0");
		expect(isCompatible(MAYAR_CONTRACT_RANGE)).toBe(true);
	});
});

describe("settings resolution", () => {
	it("Worker secrets win over stored settings, and empty values are dropped", () => {
		expect(
			resolveMayarRuntimeConfig({
				env: { MAYAR_API_KEY: "from-env", MAYAR_WEBHOOK_TOKEN: "" },
				settings: { apiKey: "from-form", webhookToken: "token-from-form", mode: "production", descriptionMarker: "", feePlan: "business" },
			}),
		).toEqual({ credentials: { apiKey: "from-env", webhookToken: "token-from-form" }, settings: { mode: "production", feePlan: "business" } });
	});

	it("reads defaults, normalises mode words, trims the base URL and the email domain", () => {
		expect(readSettings({ settings: {} })).toEqual({ mode: "sandbox", descriptionMarker: "", feePlan: "starter" });
		expect(readSettings({ settings: { mode: "LIVE", apiBaseUrl: "https://x.example/hl/v2/", fallbackEmailDomain: "@pembeli.faraqueen.id", feePlan: "gold" } }, { feePlan: "enterprise" })).toEqual({
			mode: "production",
			descriptionMarker: "",
			feePlan: "enterprise",
			apiBaseUrl: "https://x.example/hl/v2",
			fallbackEmailDomain: "pembeli.faraqueen.id",
		});
	});
});
