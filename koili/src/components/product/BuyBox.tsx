import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { BadgeCheck, Check, Headphones, RotateCcw, ShieldCheck, ShoppingCart, Truck, Wrench, Zap } from 'lucide-react'
import { fmt, disc, type Product } from './types'
import { VariantSelector } from './VariantSelector'
import { QuantitySelector } from './QuantitySelector'
import { DeliveryCard } from './DeliveryCard'
import { PaymentMethods, METHOD_LABELS } from './PaymentMethods'
import { StockBadge } from './StockBadge'
import { useSiteSettings } from '../../hooks/useSiteSettings'
import { btnDark, btnPrimary, linkQuiet, rule, softBox } from './ui'

/** Réassurances : uniquement des engagements déjà tenus ailleurs sur le site. */
const PROMISES = [
  { Icon: Truck,       title: 'Livraison',        text: "Abidjan et toutes les villes de Côte d'Ivoire" },
  { Icon: RotateCcw,   title: 'Retours simples',  text: 'Sous 14 jours, conditions détaillées dans nos CGV' },
  { Icon: ShieldCheck, title: 'Paiement sécurisé', text: 'Mobile Money et carte bancaire, via notre prestataire agréé' },
  { Icon: BadgeCheck,  title: 'Garantie constructeur', text: 'Durée et pièces couvertes précisées par le vendeur' },
  { Icon: Headphones,  title: 'Support dédié',    text: 'Conseil par WhatsApp et téléphone' },
]

/**
 * Colonne d'achat : prix, montants, déclinaisons, disponibilité, quantité,
 * commande, livraison et réassurances. L'ordre et les métriques suivent le
 * design de référence ; les couleurs restent celles de koili.
 */
export function BuyBox({
  product, qty, setQty, color, setColor, variantId, setVariantId, withAssistance, setWithAssistance,
  addedCart, onAddCart, onBuyNow,
}: {
  product: Product
  qty: number
  setQty: (q: number) => void
  color: number
  setColor: (i: number) => void
  variantId: number | null
  setVariantId: (id: number) => void
  withAssistance: boolean
  setWithAssistance: (v: boolean) => void
  addedCart: boolean
  onAddCart: () => void
  onBuyNow: () => void
}) {
  const settings = useSiteSettings()
  const variant = product.variants?.find(v => v.id === variantId)
  const price = variant?.price ?? product.price
  const stock = variant ? variant.stock : product.stock
  const outOfStock = stock !== null && stock === 0

  // Le prix barré ne porte que sur le produit de base : masqué dès qu'une
  // variante est sélectionnée plutôt que d'afficher un pourcentage trompeur.
  const showOldPrice = !variant && !!product.oldPrice
  const d = showOldPrice ? disc(product.price, product.oldPrice!) : 0

  const assistance = withAssistance && product.assistancePrice != null ? product.assistancePrice : 0
  const total = price * qty + assistance

  return (
    <div className="flex flex-col">
      {/* Prix. La TVA n'est pas suivie au catalogue : aucun montant hors taxes n'est annoncé. */}
      <p className="text-[32px] font-bold leading-none text-ink sm:text-[36px]">{fmt(price)}</p>

      {showOldPrice ? (
        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted line-through">{fmt(product.oldPrice!)}</span>
          <span className="font-semibold text-deal">−{d} % de réduction</span>
        </p>
      ) : (
        <p className="mt-1.5 text-[13px] text-muted">Prix unitaire, toutes taxes comprises.</p>
      )}

      {/* Montants et moyens de paiement acceptés. */}
      <div className={`${softBox} mt-4`}>
        <dl className="space-y-1 text-[13px]">
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Sous-total ({qty} × {fmt(price)})</dt>
            <dd className="font-semibold text-ink">{fmt(price * qty)}</dd>
          </div>
          {assistance > 0 && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Assistance technique</dt>
              <dd className="font-semibold text-ink">+{fmt(assistance)}</dd>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Total</dt>
            <dd className="font-semibold text-ink">{fmt(total)}</dd>
          </div>
        </dl>
        <p className={`${rule} mt-2 pt-2 text-[12.5px] text-muted`}>
          Payable par {METHOD_LABELS(settings.codEnabled).join(', ')}. Frais de livraison calculés à la commande.
        </p>
      </div>

      {product.colors && product.colors.length > 0 && (
        <div className="mt-4">
          <VariantSelector type="visual" name="Couleur" colors={product.colors} selected={color} onSelect={setColor} />
        </div>
      )}

      {product.variants && product.variants.length > 0 && (
        <div className="mt-4">
          <VariantSelector
            type="text"
            name="Variante"
            selected={variant?.name ?? ''}
            options={product.variants.map(v => ({ label: v.name, available: v.stock > 0 }))}
            onSelect={label => {
              const match = product.variants!.find(v => v.name === label)
              if (match) setVariantId(match.id)
            }}
          />
        </div>
      )}

      <div className="mt-4"><StockBadge stock={stock} /></div>

      <div className="mt-3">
        <p className="mb-1 text-[13px] font-medium text-muted">Quantité</p>
        <QuantitySelector qty={qty} max={stock ?? 99} onChange={setQty} />
      </div>

      {product.assistancePrice != null && (
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:border-muted">
          <input type="checkbox" checked={withAssistance}
            onChange={e => setWithAssistance(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-ink" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <Wrench size={14} aria-hidden="true" /> Assistance technique
            </span>
            <span className="mt-0.5 block text-[12.5px] text-muted">Service d'assistance technique pour ce produit</span>
          </span>
          <span className="shrink-0 text-[13px] font-bold text-ink">+{fmt(product.assistancePrice)}</span>
        </label>
      )}

      <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
        <button type="button" onClick={onBuyNow} disabled={outOfStock} className={btnPrimary}>
          {outOfStock ? 'Indisponible' : <><Zap size={16} aria-hidden="true" /> Commander maintenant</>}
        </button>
        <motion.button type="button" onClick={onAddCart} disabled={outOfStock} whileTap={{ scale: 0.98 }} className={btnDark}>
          <AnimatePresence mode="wait" initial={false}>
            {addedCart ? (
              <motion.span key="check" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
                className="flex items-center gap-2">
                <Check size={16} strokeWidth={2.5} aria-hidden="true" /> Ajouté !
              </motion.span>
            ) : (
              <motion.span key="cart" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="flex items-center gap-2">
                <ShoppingCart size={17} aria-hidden="true" /> Ajouter au panier
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      </div>

      <p className="mt-2.5">
        <Link to="/demande" className={linkQuiet}>Besoin d'un volume important ? Faire une demande</Link>
      </p>

      <DeliveryCard sellerName={product.store?.name} />

      <Reassurance codEnabled={settings.codEnabled} />
    </div>
  )
}

/** Réassurances compactes, puis les logos des moyens de paiement. */
function Reassurance({ codEnabled }: { codEnabled?: boolean }) {
  return (
    <div className={`${rule} mt-5 pt-4`}>
      <ul className="space-y-2">
        {PROMISES.map(({ Icon, title, text }) => (
          <li key={title} className="flex gap-2.5 text-[13px] leading-snug">
            <Icon size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
            <span>
              <strong className="font-semibold text-ink">{title}</strong>
              <span className="text-muted"> — {text}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4"><PaymentMethods codEnabled={codEnabled} /></div>
    </div>
  )
}
