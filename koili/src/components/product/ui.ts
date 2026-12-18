/**
 * Classes communes de la fiche produit — structure et métriques reprises du
 * design de référence (prompt « fiche produit »), couleurs mappées sur les
 * jetons koili de `src/index.css` : `ink` (texte fort, prix, bouton sombre),
 * `deal` (bouton principal, pastille promo), `base`/`border`/`muted` pour les
 * surfaces neutres. Aucune couleur nouvelle n'est introduite ici.
 */

/** Bouton principal « Acheter maintenant ». */
export const btnPrimary =
  'inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-deal px-5 text-[15px] font-bold text-white transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:bg-border disabled:text-muted disabled:hover:brightness-100'

/** Bouton secondaire « Ajouter au panier ». */
export const btnDark =
  'inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-ink px-5 text-[15px] font-bold text-white transition hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:bg-border disabled:text-muted disabled:hover:brightness-100'

/** Lien d'action discret (« Modifier », demande de devis, en savoir plus…). */
export const linkQuiet =
  'text-[13px] font-medium text-brand-dark underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

/** Contour de focus clavier, toujours visible. */
export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

/** Pastille promo. */
export const badgePromo =
  'inline-flex items-center gap-1 rounded-full bg-deal px-2.5 py-0.5 text-[12px] font-bold text-white'
/** Pastille de mise en avant. */
export const badgeDark =
  'inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-0.5 text-[12px] font-bold text-white'
/** Pastille neutre (catégorie, référence). */
export const badgeSoft =
  'inline-flex items-center gap-1 rounded-full bg-base px-2.5 py-0.5 text-[12px] font-medium text-muted'

/** Encadré d'information : fond neutre, angles de 8 px. */
export const softBox = 'rounded-lg bg-base p-4'
/** Séparateur horizontal de 1 px. */
export const rule = 'border-t border-border'
/** Titre des sections dépliables. */
export const sectionHeading = 'text-[22px] font-bold text-ink'
