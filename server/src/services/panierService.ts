import { getProduitById } from "../models/produitModel";
import {
	getAllDimensions,
	getProduitDimensionPrix,
} from "../models/dimensionModel";

// ─── Frais de livraison ─────────────────────────────────────────
// Un forfait couvre jusqu'à 3 articles d'une même dimension ; le 4e article
// déclenche un second forfait. Deux dimensions différentes s'additionnent,
// car chaque format part dans son propre emballage.
const ARTICLES_PAR_FORFAIT = 3;

// Nombre maximum de lignes distinctes acceptées dans un panier.
const LIGNES_MAX = 50;

// Tarifs utilisés quand l'article n'a pas de dimension : les dimensions ne
// concernent que les affiches.
// ⬇️ C'est ici qu'on modifie ces valeurs.
const FRAIS_PAR_DEFAUT = 5.9;
const FRAIS_PAR_CATEGORIE: Record<string, number> = {
	"Carte postale": 2.5,
};

// Une ligne telle qu'envoyée par le client (NON fiable : prix volontairement absent)
export interface LignePanier {
	produit_id: number;
	quantite: number;
	dimension_id?: number | null;
}

// Une ligne dont le prix a été re-calculé depuis la base de données
export interface LigneVerifiee {
	produit_id: number;
	quantite: number;
	prix_unitaire: number;
	dimension_id: number | null;
	produit_nom: string;
	dimension_label: string | null;
}

// Une ligne de livraison telle qu'elle est affichée : un envoi par format.
// Les frais ne sont JAMAIS rattachés à un produit ni répartis entre eux —
// un même format partagé par deux produits reste un seul forfait.
export interface DetailFraisLivraison {
	label: string; // "30 × 40 cm"
	quantite: number; // articles de ce format
	nb_forfaits: number; // 2 dès 4 articles
	forfait_unitaire: number;
	montant: number; // nb_forfaits x forfait_unitaire
}

export interface PanierVerifie {
	lignesVerifiees: LigneVerifiee[];
	frais_details: DetailFraisLivraison[];
	sous_total: number; // articles seuls, en euros
	frais_livraison: number; // en euros
	montant_total: number; // sous_total + frais_livraison, en euros
}

// Ce qui sert au calcul des frais, sans alourdir LigneVerifiee
export interface LigneAvecLivraison {
	ligne: LigneVerifiee;
	groupe: string; // articles partageant le même emballage
	libelle: string; // nom lisible de ce groupe
	forfait: number; // tarif d'un envoi pour ce groupe
}

const arrondir = (montant: number): number => Math.round(montant * 100) / 100;

// Partie PURE du calcul : aucun accès à la base, donc testable directement.
// Un forfait par tranche de 3 articles entamée, pour chaque groupe d'emballage.
export const composerPanier = (details: LigneAvecLivraison[]): PanierVerifie => {
	const lignesVerifiees = details.map((detail) => detail.ligne);

	const sous_total = arrondir(
		lignesVerifiees.reduce(
			(total, ligne) => total + ligne.quantite * ligne.prix_unitaire,
			0,
		),
	);

	const groupes = new Map<string, DetailFraisLivraison>();
	for (const detail of details) {
		const cumul = groupes.get(detail.groupe);
		const quantite = (cumul?.quantite ?? 0) + detail.ligne.quantite;
		const nb_forfaits = Math.ceil(quantite / ARTICLES_PAR_FORFAIT);
		groupes.set(detail.groupe, {
			label: detail.libelle,
			quantite,
			nb_forfaits,
			forfait_unitaire: detail.forfait,
			montant: arrondir(nb_forfaits * detail.forfait),
		});
	}

	const frais_details = [...groupes.values()];
	const frais_livraison = arrondir(
		frais_details.reduce((total, frais) => total + frais.montant, 0),
	);

	return {
		lignesVerifiees,
		frais_details,
		sous_total,
		frais_livraison,
		montant_total: arrondir(sous_total + frais_livraison),
	};
};

// Recalcule prix et montant total UNIQUEMENT à partir de la base de données.
// On ne fait jamais confiance aux prix envoyés par le client : c'est le point
// de sécurité central avant tout paiement réel.
export const calculerPanier = async (
	lignes: LignePanier[],
): Promise<PanierVerifie> => {
	if (!Array.isArray(lignes) || lignes.length === 0) {
		throw new Error("Panier vide ou invalide");
	}
	// Chaque ligne déclenche une requête produit : on borne le coût d'un appel.
	if (lignes.length > LIGNES_MAX) {
		throw new Error(`Un panier ne peut pas dépasser ${LIGNES_MAX} articles différents`);
	}

	const toutesLesDimensions = await getAllDimensions();

	const details: LigneAvecLivraison[] = await Promise.all(
		lignes.map(async (ligne) => {
			const quantite = Number(ligne.quantite);
			if (!Number.isInteger(quantite) || quantite <= 0) {
				throw new Error(`Quantité invalide pour le produit ${ligne.produit_id}`);
			}

			const produit = await getProduitById(ligne.produit_id);
			if (!produit) throw new Error(`Produit ${ligne.produit_id} introuvable`);

			let prix_unitaire = Number(produit.prix);
			let dimension_label: string | null = null;

			// Sans dimension, le tarif dépend de la catégorie du produit
			let groupe = `categorie:${produit.categorie}`;
			let libelle = String(produit.categorie);
			let forfait = FRAIS_PAR_CATEGORIE[produit.categorie] ?? FRAIS_PAR_DEFAUT;

			if (ligne.dimension_id) {
				const prixDimension = await getProduitDimensionPrix(
					ligne.produit_id,
					ligne.dimension_id,
				);
				if (prixDimension === null) {
					throw new Error(
						`Dimension ${ligne.dimension_id} non disponible pour le produit ${ligne.produit_id}`,
					);
				}
				prix_unitaire = Number(prixDimension);
				const dim = toutesLesDimensions.find((d) => d.id === ligne.dimension_id);
				dimension_label = dim?.label ?? null;

				groupe = `dimension:${ligne.dimension_id}`;
				if (dim) {
					libelle = dim.label;
					forfait = Number(dim.frais_livraison);
				}
			}

			return {
				ligne: {
					produit_id: ligne.produit_id,
					quantite,
					prix_unitaire,
					dimension_id: ligne.dimension_id ?? null,
					produit_nom: produit.nom,
					dimension_label,
				},
				groupe,
				libelle,
				forfait,
			};
		}),
	);

	return composerPanier(details);
};
