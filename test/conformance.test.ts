/** The contract conformance suite from emdash-niaga-commerce-contracts, run against Mayar with a fake Mayar API. */
import { describe, it } from "vitest";
import { describePaymentProviderConformance } from "emdash-niaga-commerce-contracts/conformance";
import { createFailingRuntime, createFakeRuntime } from "emdash-niaga-commerce-contracts/testing";
import { createMayarProvider } from "../src/index.js";
import { API_KEY, WEBHOOK_TOKEN, fakeMayar } from "./fake-mayar.js";
import { PAYMENT_RECEIVED } from "./fixtures.js";

const delivery = (headers: Record<string, string>) => ({
	rawBody: JSON.stringify(PAYMENT_RECEIVED()),
	headers: { "content-type": "application/json", ...headers },
	url: "https://store.example/api/webhooks/mayar",
	receivedAt: "2026-12-02T03:00:00.000Z",
});

describePaymentProviderConformance(
	{ describe, it },
	{
		provider: createMayarProvider({ defaults: { descriptionMarker: "faraqueen-order:" } }),
		runtime: () => fakeMayar().runtime(),
		failingRuntime: (status) => createFailingRuntime(status, { credentials: { apiKey: API_KEY, webhookToken: WEBHOOK_TOKEN } }),
		unconfiguredRuntime: () => createFakeRuntime(),
		webhooks: () => ({
			valid: delivery({ "x-callback-token": WEBHOOK_TOKEN }),
			forged: [
				delivery({ "x-callback-token": "guessed-token" }),
				delivery({ authorization: "Bearer guessed-token" }),
				delivery({}),
			],
		}),
	},
);
