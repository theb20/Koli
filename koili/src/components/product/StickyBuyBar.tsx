import { ShoppingCart, Zap } from 'lucide-react'
import { fmt, type Product } from './types'
import { btnDark, btnPrimary } from './ui'

/**
 * Barre d'achat fixe : elle glisse depuis le bas dès que le bloc d'achat sort
 * de l'écran par le haut. Sur mobile, seuls le prix et le bouton principal
 * restent visibles.
 */
export function StickyBuyBar({ product, visible, variantLabel, price, stock, onAddCart, onBuyNow }: {
  product: Product
  visible: boolean
  variantLabel?: string | null
  price: number
  stock: number | null
  onAddCart: () => void
  onBuyNow: () => void
}) {
  const outOfStock = stock !== null && stock === 0
  const tab = visible ? 0 : -1
  const subtitle = [product.brand, variantLabel].filter(Boolean).join(' · ')

  return (
    <div aria-hidden={!visible}
      className={`fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 backdrop-blur transition-transform duration-300 ease-out motion-reduce:transition-none ${
        visible ? 'translate-y-0' : 'pointer-events-none translate-y-full'
      }`}>
      <div className="mx-auto flex w-full max-w-[1230px] items-center gap-3 px-4 py-2.5 sm:px-6 lg:px-12">
        <span className="hidden h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-base sm:flex">
          <img src={product.thumbnails[0]} alt="" className="h-full w-full object-contain p-1" />
        </span>

        <span className="hidden min-w-0 flex-1 sm:block">
          <span className="block truncate text-[14px] font-semibold text-ink">{product.name}</span>
          {subtitle && <span className="block truncate text-[12.5px] text-muted">{subtitle}</span>}
        </span>

        <span className="shrink-0 sm:text-right">
          <span className="block whitespace-nowrap text-[17px] font-bold text-ink">{fmt(price)}</span>
        </span>

        <span className="ml-auto flex min-w-0 flex-1 shrink-0 items-center gap-2 sm:ml-0 sm:flex-none">
          <button type="button" onClick={onBuyNow} disabled={outOfStock || !visible} tabIndex={tab}
            className={`${btnPrimary} h-11 w-full whitespace-nowrap px-4 text-[14px] sm:w-auto`}>
            <Zap size={15} aria-hidden="true" /> Commander
          </button>
          {/* Sur mobile, seul le bouton principal reste : l'enveloppe masque le second. */}
          <span className="hidden sm:block">
            <button type="button" onClick={onAddCart} disabled={outOfStock || !visible} tabIndex={tab}
              className={`${btnDark} h-11 w-auto whitespace-nowrap px-4 text-[14px]`}>
              <ShoppingCart size={16} aria-hidden="true" /> Ajouter au panier
            </button>
          </span>
        </span>
      </div>
    </div>
  )
}
