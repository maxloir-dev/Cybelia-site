import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifierZoneLivraison } from "./livraisonService";

const adresse = (pays: string, code_postal: string) => ({ pays, code_postal });

describe("verifierZoneLivraison", () => {
	it("accepte la France métropolitaine", () => {
		assert.equal(verifierZoneLivraison(adresse("France", "44000")), null);
		assert.equal(verifierZoneLivraison(adresse(" france ", "75011")), null);
		assert.equal(
			verifierZoneLivraison(adresse("France métropolitaine", "33000")),
			null,
		);
	});

	it("accepte la Corse", () => {
		assert.equal(verifierZoneLivraison(adresse("France", "20000")), null);
		assert.equal(verifierZoneLivraison(adresse("France", "20600")), null);
	});

	it("refuse les DOM-TOM", () => {
		for (const cp of ["97400", "97100", "98800"]) {
			assert.notEqual(
				verifierZoneLivraison(adresse("France", cp)),
				null,
				`${cp} devrait être refusé`,
			);
		}
	});

	it("refuse un autre pays", () => {
		assert.notEqual(verifierZoneLivraison(adresse("Belgique", "1000")), null);
		assert.notEqual(verifierZoneLivraison(adresse("", "44000")), null);
	});

	it("refuse un code postal mal formé", () => {
		for (const cp of ["4400", "440000", "44 000", "abcde", ""]) {
			assert.notEqual(
				verifierZoneLivraison(adresse("France", cp)),
				null,
				`"${cp}" devrait être refusé`,
			);
		}
	});
});
