import type { LivraisonData } from "../models/commandeModel";

// ============================================
// Zone de livraison : France métropolitaine et Corse uniquement.
// Les DOM-TOM (codes postaux 97xxx et 98xxx) sont exclus, conformément à
// l'article 7 des CGV. Isolé ici pour rester testable sans configuration
// Stripe ni accès à la base.
// ============================================
const PAYS_AUTORISES = ["france", "france métropolitaine", "fr"];

// Renvoie un message d'erreur, ou null si la destination est acceptée.
export const verifierZoneLivraison = (
	livraison: Pick<LivraisonData, "pays" | "code_postal">,
): string | null => {
	const pays = (livraison.pays ?? "").trim().toLowerCase();
	if (!PAYS_AUTORISES.includes(pays)) {
		return "Nous ne livrons qu'en France métropolitaine";
	}

	const codePostal = (livraison.code_postal ?? "").trim();
	if (!/^\d{5}$/.test(codePostal)) {
		return "Code postal invalide";
	}
	// 20xxx (Corse) reste accepté ; 97xxx et 98xxx sont hors zone.
	if (/^9[78]/.test(codePostal)) {
		return "Nous ne livrons pas en dehors de la France métropolitaine";
	}

	return null;
};
