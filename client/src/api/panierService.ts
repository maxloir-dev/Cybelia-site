import api from "./axios";

export interface LignePanierApi {
	produit_id: number;
	quantite: number;
	dimension_id?: number | null;
}

// Une ligne de livraison par format d'envoi, calculée par le serveur.
export interface DetailFraisLivraison {
	label: string; // "30 × 40 cm"
	quantite: number;
	nb_forfaits: number;
	forfait_unitaire: number;
	montant: number;
}

// Une ligne produit telle que le serveur l'a revalorisée depuis la base.
// C'est elle qui est affichée : jamais le prix stocké dans le panier local.
export interface LigneEstimee {
	produit_id: number;
	quantite: number;
	prix_unitaire: number;
	dimension_id: number | null;
	produit_nom: string;
	dimension_label: string | null;
}

export interface EstimationPanier {
	lignes: LigneEstimee[];
	sous_total: number;
	frais_details: DetailFraisLivraison[];
	frais_livraison: number;
	montant_total: number;
}

// Montants recalculés par le serveur : le front n'applique aucun barème
// de livraison lui-même, c'est la base de données qui fait foi.
export const estimerPanier = async (
	lignes: LignePanierApi[],
): Promise<EstimationPanier> => {
	const response = await api.post("/panier/estimation", { lignes });
	return response.data;
};
