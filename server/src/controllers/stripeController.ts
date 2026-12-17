import type { Request, Response } from "express";
import stripe from "../config/stripe";

// Types dérivés du SDK (évite la dépendance au chemin interne des types Stripe)
type StripeEvent = ReturnType<typeof stripe.webhooks.constructEvent>;
type StripePaymentIntent = Awaited<ReturnType<typeof stripe.paymentIntents.create>>;
import type { AuthRequest } from "../middlewares/authMiddleware";
import { calculerPanier, type LignePanier } from "../services/panierService";
import { verifierZoneLivraison } from "../services/livraisonService";
import {
	createCommande,
	createLignesCommande,
	getCommandeByPaymentIntentId,
	type LivraisonData,
} from "../models/commandeModel";
import { envoyerEmailConfirmationCommande } from "../config/email";

// Un PaymentIntent déjà confirmé ou annulé ne peut plus être modifié ;
// seul celui qui attend encore un moyen de paiement est réutilisable.
const STATUTS_REUTILISABLES = ["requires_payment_method", "requires_confirmation"];

// Réutilise le PaymentIntent fourni par le client s'il lui appartient et s'il
// est encore modifiable, sinon en crée un nouveau.
async function creerOuMettreAJour(
	payment_intent_id: string | undefined,
	utilisateur_id: number,
	amount: number,
	metadata: Record<string, string>,
) {
	if (payment_intent_id) {
		try {
			const existant = await stripe.paymentIntents.retrieve(payment_intent_id);
			// Un id est devinable : on vérifie que le PaymentIntent est bien celui
			// de l'utilisateur authentifié avant d'y toucher.
			if (
				existant.metadata?.utilisateur_id === String(utilisateur_id) &&
				STATUTS_REUTILISABLES.includes(existant.status)
			) {
				return await stripe.paymentIntents.update(payment_intent_id, {
					amount,
					metadata,
				});
			}
		} catch (err: any) {
			// Id inconnu ou expiré : on retombe simplement sur une création.
			console.warn("[create-payment-intent] réutilisation impossible :", err?.code);
		}
	}

	return await stripe.paymentIntents.create({
		amount,
		currency: "eur",
		payment_method_types: ["card"],
		metadata,
	});
}

// ============================================
// Création du PaymentIntent
// Le client connecté envoie ses lignes de panier (PAS le montant) et son
// adresse de livraison. On recalcule le montant depuis la DB, et on stocke
// dans la metadata du PaymentIntent tout ce qu'il faut pour reconstruire la
// commande côté serveur quand le paiement réussira (via le webhook).
// ============================================
export const createPaymentIntent = async (req: AuthRequest, res: Response) => {
	const { lignes, livraison, payment_intent_id } = req.body as {
		lignes: LignePanier[];
		livraison: LivraisonData;
		payment_intent_id?: string;
	};
	const utilisateur_id = req.utilisateur!.id;

	if (!livraison || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(livraison.email)) {
		res.status(400).json({ error: "Email de livraison invalide" });
		return;
	}

	// Les CGV (article 7) limitent la vente à la France métropolitaine.
	// Le client n'a plus de champ libre, mais la requête peut être forgée.
	const erreurZone = verifierZoneLivraison(livraison);
	if (erreurZone) {
		res.status(400).json({ error: erreurZone });
		return;
	}

	// Le montant est recalculé depuis la DB — jamais celui fourni par le client.
	// Un panier invalide est une erreur du client : 400.
	let amount: number;
	let sous_total: number;
	let frais_livraison: number;
	try {
		const panier = await calculerPanier(lignes);
		sous_total = panier.sous_total;
		frais_livraison = panier.frais_livraison;

		// Stripe attend un entier en centimes.
		amount = Math.round(panier.montant_total * 100);
		if (!Number.isInteger(amount) || amount <= 0) {
			res.status(400).json({ error: "Montant invalide" });
			return;
		}
	} catch (err: any) {
		console.error("[create-payment-intent] panier invalide :", {
			message: err?.message,
			utilisateur_id,
			nb_lignes: Array.isArray(lignes) ? lignes.length : 0,
		});
		res.status(400).json({ error: err.message });
		return;
	}

	// À partir d'ici, l'échec ne vient plus du client mais de Stripe : 502.
	try {

		// Lignes compactées pour tenir dans la metadata (limite 500 caractères/valeur) :
		// [[produit_id, quantite, dimension_id|0], ...]
		const lignesCompactes = JSON.stringify(
			lignes.map((l) => [l.produit_id, l.quantite, l.dimension_id ?? 0]),
		);

		const metadata = {
				utilisateur_id: String(utilisateur_id),
				lignes: lignesCompactes,
				// Montants figés à la création : le webhook les relit au lieu de
				// les recalculer, pour que la commande reflète ce qui a été facturé
				// même si un prix change en base entre-temps.
				sous_total: sous_total.toFixed(2),
				frais_livraison: frais_livraison.toFixed(2),
				// Adresse de livraison éclatée par champ (chaque valeur reste courte)
				prenom: livraison.prenom,
				nom: livraison.nom,
				email: livraison.email,
				telephone: livraison.telephone ?? "",
				adresse: livraison.adresse,
				code_postal: livraison.code_postal,
				ville: livraison.ville,
				pays: livraison.pays,
		};

		// Le tunnel peut relancer cet appel (changement de panier ou d'adresse).
		// Mettre à jour le PaymentIntent existant évite d'en semer des dizaines
		// en « requires_payment_method » dans le tableau de bord Stripe.
		const paymentIntent = await creerOuMettreAJour(
			payment_intent_id,
			utilisateur_id,
			amount,
			metadata,
		);

		res.json({
			clientSecret: paymentIntent.client_secret,
			paymentIntentId: paymentIntent.id,
		});
	} catch (err: any) {
		// Jamais de clé ni de donnée de carte ici : seulement de quoi
		// identifier la panne dans les logs Railway.
		console.error("[create-payment-intent] échec Stripe :", {
			type: err?.type,
			code: err?.code,
			statut_stripe: err?.statusCode,
			message: err?.raw?.message ?? err?.message,
			amount,
			utilisateur_id,
			nb_lignes: Array.isArray(lignes) ? lignes.length : 0,
		});
		res.status(502).json({ error: err?.raw?.message ?? err.message });
	}
};

// ============================================
// Webhook Stripe
// C'EST ICI que la commande est réellement créée, sur l'événement
// payment_intent.succeeded vérifié par signature. Le client ne fait plus foi.
// La requête arrive en body BRUT (voir le montage dans index.ts).
// ============================================
export const handleWebhook = async (req: Request, res: Response) => {
	const signature = req.headers["stripe-signature"];
	const secret = process.env.STRIPE_WEBHOOK_SECRET;

	if (!secret) {
		console.error("[webhook] STRIPE_WEBHOOK_SECRET manquante");
		res.status(500).send("Webhook non configuré");
		return;
	}

	let event: StripeEvent;
	try {
		// req.body est un Buffer (express.raw) — requis pour vérifier la signature
		event = stripe.webhooks.constructEvent(req.body, signature as string, secret);
	} catch (err: any) {
		console.error("[webhook] signature invalide :", err.message);
		res.status(400).send(`Webhook Error: ${err.message}`);
		return;
	}

	// On répond 200 vite ; le traitement long est encadré pour ne jamais throw.
	if (event.type === "payment_intent.succeeded") {
		const pi = event.data.object as StripePaymentIntent;
		try {
			await creerCommandeDepuisPaymentIntent(pi);
		} catch (err) {
			console.error("[webhook] échec création commande :", err);
			// On renvoie 500 pour que Stripe réessaie (idempotence assurée en DB)
			res.status(500).send("Erreur de traitement");
			return;
		}
	}

	res.json({ received: true });
};

// Reconstruit et enregistre la commande à partir de la metadata du PaymentIntent
async function creerCommandeDepuisPaymentIntent(pi: StripePaymentIntent) {
	// Idempotence : si la commande existe déjà pour ce PaymentIntent, on ne refait rien
	const existante = await getCommandeByPaymentIntentId(pi.id);
	if (existante) {
		console.log(`[webhook] commande déjà créée pour ${pi.id} (ignoré)`);
		return;
	}

	const m = pi.metadata;
	const utilisateur_id = Number(m.utilisateur_id);
	const lignesBrutes: number[][] = JSON.parse(m.lignes ?? "[]");
	const lignes: LignePanier[] = lignesBrutes.map(([produit_id, quantite, dim]) => ({
		produit_id,
		quantite,
		dimension_id: dim || null,
	}));

	const livraison: LivraisonData = {
		prenom: m.prenom,
		nom: m.nom,
		email: m.email,
		telephone: m.telephone || undefined,
		adresse: m.adresse,
		code_postal: m.code_postal,
		ville: m.ville,
		pays: m.pays,
	};

	// Les lignes sont revalorisées depuis la base pour figer nom, format et prix
	// unitaire dans la commande. Le MONTANT, lui, ne vient pas de ce recalcul :
	// seul pi.amount dit ce qui a réellement été débité.
	const {
		lignesVerifiees,
		montant_total: montant_recalcule,
		frais_livraison: frais_recalcules,
	} = await calculerPanier(lignes);

	const montant_total = pi.amount / 100;
	// Frais figés à la création du PaymentIntent ; repli sur le recalcul pour
	// les PaymentIntents créés avant l'ajout de cette metadata.
	const frais_livraison = m.frais_livraison
		? Number(m.frais_livraison)
		: frais_recalcules;

	// Un écart signale qu'un prix ou un tarif a bougé entre le paiement et le
	// webhook : la commande reste juste (pi.amount fait foi), mais il faut le savoir.
	if (Math.round(montant_recalcule * 100) !== pi.amount) {
		console.error("[webhook] écart de montant détecté", {
			payment_intent: pi.id,
			debite_centimes: pi.amount,
			recalcule_centimes: Math.round(montant_recalcule * 100),
		});
	}

	const commande_id = await createCommande(
		utilisateur_id,
		montant_total,
		frais_livraison,
		livraison,
		pi.id,
	);
	await createLignesCommande(commande_id, lignesVerifiees);

	envoyerEmailConfirmationCommande(
		livraison.email,
		livraison.prenom,
		commande_id,
		lignesVerifiees,
		frais_livraison,
		montant_total,
	).catch((err) => console.error("[EMAIL] Échec envoi confirmation:", err));

	console.log(`[webhook] commande ${commande_id} créée pour ${pi.id}`);
}
