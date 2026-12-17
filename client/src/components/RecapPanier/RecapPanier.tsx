import type { EstimationPanier } from "../../api/panierService";
import "./RecapPanier.css";

interface RecapPanierProps {
	estimation: EstimationPanier | null;
	titre?: string;
}

// Récapitulatif monétaire du panier, partagé par /panier et /checkout.
// Tous les montants viennent du serveur (calculerPanier) : ce qui est affiché
// ici est exactement ce qui sera débité par Stripe, prix produits compris.
function RecapPanier({ estimation, titre = "Récapitulatif" }: RecapPanierProps) {
	if (!estimation) {
		return (
			<div className="recap">
				<h2 className="recap__titre">{titre}</h2>
				<p className="recap__attente">Calcul en cours…</p>
			</div>
		);
	}

	// Tolérance à une réponse d'API antérieure (front déployé avant le serveur) :
	// sans ces défauts, le rendu lèverait et, faute d'ErrorBoundary, blanchirait
	// toute la page au lieu de dégrader le récap.
	const lignes = estimation.lignes ?? [];
	const fraisDetails = estimation.frais_details ?? [];

	return (
		<div className="recap">
			<h2 className="recap__titre">{titre}</h2>

			<div className="recap__lignes">
				{lignes.map((ligne) => (
					<div
						key={`${ligne.produit_id}-${ligne.dimension_id ?? 0}`}
						className="recap__ligne"
					>
						<span className="recap__nom">
							{ligne.quantite}× {ligne.produit_nom}
							{ligne.dimension_label && ` — ${ligne.dimension_label}`}
						</span>
						<span>{(ligne.quantite * ligne.prix_unitaire).toFixed(2)} €</span>
					</div>
				))}
			</div>

			<div className="recap__ligne recap__ligne--sous-total">
				<span>Sous-total</span>
				<span>{estimation.sous_total.toFixed(2)} €</span>
			</div>

			<div className="recap__ligne">
				<span>Livraison</span>
				<span>{estimation.frais_livraison.toFixed(2)} €</span>
			</div>

			{fraisDetails.length > 0 && (
				<div className="recap__frais-detail">
					{fraisDetails.map((frais) => (
						<p key={frais.label} className="recap__frais-ligne">
							{frais.label} · {frais.quantite} article
							{frais.quantite > 1 ? "s" : ""} — {frais.montant.toFixed(2)} €
						</p>
					))}
					<p className="recap__frais-regle">
						1 forfait par lot de 3 articles d'un même format
					</p>
				</div>
			)}

			<div className="recap__ligne recap__ligne--total">
				<span>Total</span>
				<span>{estimation.montant_total.toFixed(2)} €</span>
			</div>
		</div>
	);
}

export default RecapPanier;
