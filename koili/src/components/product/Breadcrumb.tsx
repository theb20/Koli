import { Link } from 'react-router-dom'
import { ShareBar } from './ShareBar'
import { focusRing } from './ui'

export type BreadcrumbItem = { label: string; to?: string }

/**
 * Fil d'Ariane de la fiche produit, avec les boutons de partage alignés à
 * droite sur desktop et replacés sous le fil d'Ariane sur mobile.
 */
export function Breadcrumb({ items, shareUrl, shareTitle, shareText }: {
  items: BreadcrumbItem[]
  shareUrl: string
  shareTitle: string
  shareText?: string
}) {
  const links = items.filter(i => i.label)

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <nav aria-label="Fil d'Ariane" className="min-w-0 text-[12.5px]">
        <ol className="flex flex-wrap items-center gap-1.5 text-muted">
          {links.map((item, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              {item.to ? (
                <>
                  <Link to={item.to} className={`underline-offset-2 hover:text-brand-dark hover:underline ${focusRing}`}>
                    {item.label}
                  </Link>
                  <span aria-hidden="true" className="text-border">/</span>
                </>
              ) : (
                <span aria-current="page" className="max-w-[46ch] truncate font-medium text-ink">{item.label}</span>
              )}
            </li>
          ))}
        </ol>
      </nav>

      <ShareBar url={shareUrl} title={shareTitle} text={shareText} />
    </div>
  )
}
