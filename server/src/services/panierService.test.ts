import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	composerPanier,
	type LigneAvecLivraison,
	type LigneVerifiee,
} from "./panierService";

// Fabrique une ligne de panier déjà vérifiée, comme le ferait la base.
const ligne = (
	produit_id: number,
	prix_unitaire: number,
	quantite: number,
	dimension_id: number | null,
	dimension_label: string | null,
): LigneVerifiee => ({
	produit_id,
	quantite,
	prix_unitaire,
	dimension_id,
	produit_nom: `Produit ${produit_id}`,
	dimension_label,
});

// Groupe d'emballage : la dimension si elle existe, sinon la catégorie.
const detail = (
	l: LigneVerifiee,
	libelle: string,
	forfait: number,
): LigneAvecLivraison => ({
	ligne: l,
	groupe: l.dimension_id ? `dimension:${l.dimension_id}` : `categorie:${libelle}`,
	libelle,
	forfait,
});

// L'invariant qui compte : ce qui est affiché au client doit faire,
// au centime près, le montant envoyé à Stripe.
const verifierInvariant = (panier: ReturnType<typeof composerPanier>) => {
	const sommeLignes = panier.lignesVerifiees.reduce(
		(total, l) => total + l.quantite * l.prix_unitaire,
		0,
	);
	const sommeFrais = panier.frais_details.reduce((t, f) => t + f.montant, 0);
	const sommeAffichee = Math.round((sommeLignes + sommeFrais) * 100) / 100;

	assert.equal(
		sommeAffichee,
		panier.montant_total,
		"la somme des lignes affichées doit égaler le montant total",
	);
	assert.equal(
		Math.round(panier.montant_total * 100),
		Math.round((panier.sous_total + panier.frais_livraison) * 100),
		"montant_total doit valoir sous_total + frais_livraison",
	);
};

describe("composerPanier", () => {
	it("facture un seul forfait pour 2 articles du même format", () => {
		const panier = composerPanier([
			detail(ligne(1, 800, 2, 4, "30 × 40 cm"), "30 × 40 cm", 5.9),
		]);

		assert.equal(panier.sous_total, 1600);
		assert.equal(panier.frais_livraison, 5.9);
		assert.equal(panier.montant_total, 1605.9);
		assert.equal(panier.frais_details.length, 1);
		assert.deepEqual(panier.frais_details[0], {
			label: "30 × 40 cm",
			quantite: 2,
			nb_forfaits: 1,
			forfait_unitaire: 5.9,
			montant: 5.9,
		});
		verifierInvariant(panier);
	});

	it("passe à 2 forfaits au 4e article du même format", () => {
		const panier = composerPanier([
			detail(ligne(1, 10, 4, 4, "30 × 40 cm"), "30 × 40 cm", 5.9),
		]);

		assert.equal(panier.frais_details[0].nb_forfaits, 2);
		assert.equal(panier.frais_livraison, 11.8);
		assert.equal(panier.montant_total, 51.8);
		verifierInvariant(panier);
	});

	it("additionne deux formats différents, chacun sa ligne", () => {
		const panier = composerPanier([
			detail(ligne(1, 20, 1, 4, "30 × 40 cm"), "30 × 40 cm", 5.9),
			detail(ligne(2, 30, 1, 5, "50 × 70 cm"), "50 × 70 cm", 11.9),
		]);

		assert.equal(panier.frais_details.length, 2);
		assert.equal(panier.frais_livraison, 17.8);
		assert.equal(panier.montant_total, 67.8);
		verifierInvariant(panier);
	});

	it("ne facture qu'un forfait quand deux produits partagent un format, sans le répartir", () => {
		const panier = composerPanier([
			detail(ligne(1, 20, 1, 4, "30 × 40 cm"), "30 × 40 cm", 5.9),
			detail(ligne(2, 25, 2, 4, "30 × 40 cm"), "30 × 40 cm", 5.9),
		]);

		assert.equal(panier.frais_details.length, 1, "un seul envoi pour ce format");
		assert.equal(panier.frais_details[0].quantite, 3);
		assert.equal(panier.frais_details[0].montant, 5.9);
		assert.equal(panier.montant_total, 75.9);
		verifierInvariant(panier);
	});

	it("regroupe par catégorie les articles sans dimension", () => {
		const panier = composerPanier([
			detail(ligne(1, 3, 2, null, null), "Carte postale", 2.5),
			detail(ligne(2, 3, 2, null, null), "Carte postale", 2.5),
		]);

		assert.equal(panier.frais_details.length, 1);
		assert.equal(panier.frais_details[0].quantite, 4);
		assert.equal(panier.frais_details[0].nb_forfaits, 2);
		assert.equal(panier.frais_livraison, 5);
		verifierInvariant(panier);
	});

	it("garde des centimes justes sur des prix non ronds", () => {
		const panier = composerPanier([
			detail(ligne(1, 12.35, 3, 2, "13 × 18 cm"), "13 × 18 cm", 4.9),
			detail(ligne(2, 7.99, 1, 5, "50 × 70 cm"), "50 × 70 cm", 11.9),
		]);

		assert.equal(panier.sous_total, 45.04);
		assert.equal(panier.frais_livraison, 16.8);
		assert.equal(panier.montant_total, 61.84);
		verifierInvariant(panier);
	});
});
