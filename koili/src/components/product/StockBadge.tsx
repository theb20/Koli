/**
 * Pastille d'état de stock. Les couleurs restent sémantiques (vert = disponible,
 * ambre = stock faible, rouge = rupture) : jamais passées en couleur de marque.
 *
 * `stock === null` : le catalogue ne suit pas le stock de ce produit — on
 * annonce « Disponibilité sur demande » plutôt qu'un état inventé.
 */
const LOW_STOCK = 10

export function StockBadge({ stock }: { stock: number | null }) {
  const base = 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold'

  if (stock === null) {
    return <span className={`${base} bg-base text-muted`}>Disponibilité sur demande</span>
  }
  if (stock === 0) {
    return (
      <span className={`${base} bg-red-50 text-red-700`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-red-600" /> Rupture de stock
      </span>
    )
  }
  if (stock <= LOW_STOCK) {
    return (
      <span className={`${base} bg-amber-50 text-amber-800`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500" /> Stock faible : plus que {stock}
      </span>
    )
  }
  return (
    <span className={`${base} bg-green-50 text-green-800`}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-600" /> En stock
    </span>
  )
}
