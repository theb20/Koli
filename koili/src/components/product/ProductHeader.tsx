import { Link } from 'react-router-dom'
import { Info, Star, Store } from 'lucide-react'
import type { Product } from './types'
import { BADGE_LABEL, BADGE_STYLE } from './types'
import { badgeSoft, focusRing } from './ui'
import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb'

/**
 * En-tête pleine largeur de la fiche : fil d'Ariane et partage sur une ligne,
 * marque, titre sur deux lignes maximum, repères, puis note et avis.
 * Chaque ligne disparaît quand sa donnée est absente — aucun libellé vide.
 */
export function ProductHeader({ product, shareUrl, shareText, onReviewsClick }: {
  product: Product
  shareUrl: string
  /** Message de partage pré-rempli (nom, prix, invitation à commander). */
  shareText: string
  onReviewsClick: () => void
}) {
  const crumbs: BreadcrumbItem[] = [
    { label: 'Accueil', to: '/' },
    { label: 'Catalogue', to: '/catalogue' },
    { label: product.category, to: `/catalogue?cat=${product.category}` },
    { label: product.name },
  ]

  return (
    <header className="border-b border-border pb-4">
      <Breadcrumb items={crumbs} shareUrl={shareUrl} shareTitle={product.name} shareText={shareText} />

      {product.brand && (
        <p className="mt-5 flex flex-wrap items-center gap-2 text-[14px]">
          <span className="font-semibold text-ink">{product.brand}</span>
          {product.store?.name && (
            <a href="#boutique" className={`inline-flex items-center gap-1 text-brand-dark underline-offset-2 hover:underline ${focusRing}`}>
              <Store size={14} aria-hidden="true" /> Afficher la boutique
            </a>
          )}
        </p>
      )}

      <h1 className="mt-2 line-clamp-2 text-[24px] font-bold leading-snug text-ink sm:text-[28px]">
        {product.name}
      </h1>

      {/* Repères : uniquement ce que le catalogue renseigne réellement. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {product.badge && BADGE_LABEL[product.badge] && (
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-bold ${BADGE_STYLE[product.badge]}`}>
            {BADGE_LABEL[product.badge]}
          </span>
        )}
        {product.isNew && !product.badge && <span className={badgeSoft}>Nouveauté</span>}
        {product.category && (
          <Link to={`/catalogue?cat=${product.category}`} className={`${badgeSoft} hover:bg-border ${focusRing}`}>
            {product.category}
          </Link>
        )}
      </div>

      {/* Note : affichée seulement s'il existe des avis. */}
      {product.reviews > 0 && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="flex items-center gap-0.5" role="img" aria-label={`Note : ${product.rating} sur 5`}>
            {[1, 2, 3, 4, 5].map(i => (
              <Star key={i} size={15} aria-hidden="true"
                className={i <= Math.round(product.rating) ? 'text-rating fill-rating' : 'text-border fill-border'}
              />
            ))}
          </span>
          <span className="font-semibold text-ink">{product.rating.toLocaleString('fr-FR')}</span>
          <button type="button" onClick={onReviewsClick}
            className={`text-brand-dark underline-offset-2 hover:underline ${focusRing}`}>
            {product.reviews.toLocaleString('fr-FR')} avis
          </button>
          <span title={`Basé sur ${product.reviews.toLocaleString('fr-FR')} avis`}>
            <Info size={14} aria-hidden="true" className="text-muted" />
          </span>

          {product.sold > 0 && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px bg-border" />
              <span className="text-muted">{product.sold.toLocaleString('fr-FR')}+ vendu(s)</span>
            </>
          )}
        </p>
      )}
    </header>
  )
}
