import { useState } from 'react'
import { MapPin, Store, Truck } from 'lucide-react'
import { linkQuiet, rule, focusRing } from './ui'

const CITIES = ['Abidjan', 'Bouaké', 'Yamoussoukro', 'San-Pédro', 'Korhogo', 'Daloa'] as const

/** Heure limite de commande pour une livraison au plus tôt. */
function nextCutoffLabel(): string {
  const now = new Date()
  const cutoff = new Date(now)
  cutoff.setHours(23, 0, 0, 0)
  return now < cutoff ? "aujourd'hui avant 23:00" : 'demain avant 23:00'
}

/**
 * « Livraison et promesses » : vendeur, zone de livraison, délai et frais.
 * Les frais exacts sont calculés à la commande (le barème dépend du vendeur et
 * du poids) : on annonce un ordre de grandeur, jamais un montant inventé.
 */
export function DeliveryCard({ sellerName }: { sellerName?: string | null }) {
  const [city, setCity] = useState<string>('Abidjan')
  const [editing, setEditing] = useState(false)
  const express = city === 'Abidjan'

  const row = (Icon: typeof Truck, label: string, value: React.ReactNode) => (
    <li className="flex gap-2.5 py-2">
      <Icon size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 text-[13px] leading-snug">
        <span className="text-muted">{label} </span>
        <span className="font-medium text-ink">{value}</span>
      </span>
    </li>
  )

  return (
    <section className={`${rule} mt-5 pt-4`} aria-labelledby="pd-delivery-title">
      <h2 id="pd-delivery-title" className="text-[15px] font-bold text-ink">Livraison et promesses</h2>

      <ul className="mt-1 divide-y divide-border/60">
        {row(Store, 'Vendu et expédié par', sellerName || 'Koli')}

        <li className="flex gap-2.5 py-2">
          <MapPin size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-[13px] leading-snug">
            <span className="text-muted">Livrer à </span>
            <span className="font-medium text-ink">{city}</span>
            {' — '}
            <button type="button" onClick={() => setEditing(v => !v)} aria-expanded={editing} className={linkQuiet}>
              Modifier
            </button>
            {editing && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {CITIES.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => { setCity(c); setEditing(false) }}
                    className={`rounded-full border px-2.5 py-1 text-[12px] transition-colors ${focusRing} ${
                      c === city ? 'border-ink bg-ink text-white' : 'border-border bg-surface text-ink hover:border-muted'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
          </div>
        </li>

        {row(Truck, 'Livraison estimée',
          express ? <>dès demain — commandez {nextCutoffLabel()}</> : <>en 2 à 5 jours ouvrés</>)}

        {row(Truck, 'Frais de livraison',
          <>à partir de {express ? '3 500' : '1 500'} FCFA <span className="font-normal text-muted">— montant exact calculé à la commande</span></>)}
      </ul>
    </section>
  )
}
