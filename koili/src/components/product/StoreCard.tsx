import { Link } from 'react-router-dom'
import { Store } from 'lucide-react'
import { focusRing } from './ui'

/**
 * Carte de la boutique vendeuse. Le catalogue n'expose que l'identifiant et le
 * nom du vendeur : pas de logo, pas de label « officielle » — rien n'est
 * affiché qui ne soit renseigné.
 */
export function StoreCard({ name, productsAnchor }: { name: string; productsAnchor?: boolean }) {
  const initials = name.trim().slice(0, 2).toUpperCase()

  return (
    <section id="boutique" aria-label={`Boutique ${name}`} className="border-b border-border py-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div aria-hidden="true"
          className="flex h-[88px] w-[88px] shrink-0 items-center justify-center rounded-xl bg-ink text-xl font-bold text-white">
          {initials}
        </div>

        <div className="min-w-0 flex-1">
          <h3 className="text-xl font-bold text-ink">{name}</h3>
          <p className="mt-0.5 text-[13px] text-muted">Vendeur partenaire sur Koli</p>

          <div className="mt-3 flex flex-wrap gap-2">
            {productsAnchor && (
              <a href="#boutique-produits"
                className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-semibold text-ink transition hover:bg-base ${focusRing}`}>
                <Store size={16} aria-hidden="true" /> Voir ses autres produits
              </a>
            )}
            <Link to="/catalogue"
              className={`inline-flex min-h-9 items-center justify-center rounded-md bg-base px-5 text-sm font-semibold text-ink transition hover:bg-border ${focusRing}`}>
              Tout le catalogue
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
