import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Product, Review } from './types'
import { RichDescription } from './RichDescription'
import { SpecsTable } from './SpecsTable'
import { ImportantInfo } from './ImportantInfo'
import { QnA } from './QnA'
import { ReviewSummary } from './ReviewSummary'
import { ReviewItem } from './ReviewItem'
import { ReviewForm } from './ReviewForm'
import { StoreCard } from './StoreCard'
import { focusRing, sectionHeading } from './ui'

const REVIEWS_PREVIEW = 3

/**
 * Une section dépliable. `<details>` garde le contenu dans le DOM même replié :
 * le référencement le voit.
 */
function Section({ id, title, children, nodeRef }: {
  id: string
  title: string
  children: React.ReactNode
  nodeRef?: React.Ref<HTMLDetailsElement>
}) {
  return (
    <details ref={nodeRef} id={id} open className="group border-b border-border py-4">
      <summary className={`flex cursor-pointer list-none items-center justify-between gap-3 ${focusRing}`}>
        <h2 className={sectionHeading}>{title}</h2>
        <ChevronDown size={20} aria-hidden="true" className="shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="pt-4">{children}</div>
    </details>
  )
}

/**
 * Sections pleine largeur de la fiche : description, caractéristiques, carte
 * boutique, avis, informations importantes et questions fréquentes. Une section
 * sans donnée n'est pas rendue.
 */
export function ProductSections({ product, reviews, openReviews, storeProductsAnchor }: {
  product: Product
  reviews: Review[]
  /** Jeton envoyé par le lien « N avis » de l'en-tête : déplie et fait défiler. */
  openReviews: { at: number } | null
  storeProductsAnchor?: boolean
}) {
  const reviewsRef = useRef<HTMLDetailsElement>(null)
  const [filter, setFilter] = useState<number | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [showForm, setShowForm] = useState(false)

  useEffect(() => {
    if (!openReviews || !reviewsRef.current) return
    reviewsRef.current.open = true
    reviewsRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [openReviews])

  const specRows = [
    ...(product.brand ? [{ label: 'Marque', value: product.brand }] : []),
    ...(product.category ? [{ label: 'Catégorie', value: product.category }] : []),
    ...(product.specs ?? []),
  ]

  const filtered = filter ? reviews.filter(r => r.rating === filter) : reviews
  const shown = showAll ? filtered : filtered.slice(0, REVIEWS_PREVIEW)
  const hasDescription = !!product.description || (product.descriptionBlocks?.length ?? 0) > 0

  return (
    <div className="mt-8 border-t border-border">
      {hasDescription && (
        <Section id="description" title="Description du produit">
          <div className="w-full min-w-0 max-w-3xl">
            <RichDescription description={product.description} blocks={product.descriptionBlocks} />
          </div>
        </Section>
      )}

      <Section id="caracteristiques" title="Caractéristiques">
        <SpecsTable specs={specRows} />
      </Section>

      {product.store?.name && <StoreCard name={product.store.name} productsAnchor={storeProductsAnchor} />}

      <Section id="avis" title={`Avis clients${reviews.length > 0 ? ` (${reviews.length})` : ''}`} nodeRef={reviewsRef}>
        <div className="max-w-3xl">
          <ReviewSummary reviews={reviews} activeFilter={filter} onFilter={setFilter} />

          <div className="mb-8">
            <button type="button" onClick={() => setShowForm(f => !f)} aria-expanded={showForm}
              className={`text-sm font-semibold text-ink underline underline-offset-2 ${focusRing}`}>
              Laisser un avis
            </button>
            {showForm && (
              <div className="mt-5 rounded-lg border border-border bg-surface p-6">
                <ReviewForm productId={product.id} onSubmit={() => setShowForm(false)} />
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">
              {filter ? 'Aucun avis avec cette note.' : "Aucun avis pour l'instant. Soyez le premier !"}
            </p>
          ) : (
            <>
              <div>{shown.map(r => <ReviewItem key={r.id} review={r} />)}</div>
              {filtered.length > REVIEWS_PREVIEW && (
                <button type="button" onClick={() => setShowAll(v => !v)} aria-expanded={showAll}
                  className={`mt-3 w-full rounded-md border border-border py-2 text-sm font-semibold text-ink transition hover:bg-base ${focusRing}`}>
                  {showAll ? 'Voir moins d’avis' : 'Voir tous les avis'}
                </button>
              )}
            </>
          )}
        </div>
      </Section>

      <Section id="informations" title="Informations importantes">
        <ImportantInfo />
      </Section>

      <Section id="questions" title="Questions fréquentes">
        <QnA />
      </Section>
    </div>
  )
}
