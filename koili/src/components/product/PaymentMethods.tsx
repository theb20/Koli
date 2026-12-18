/**
 * Moyens de paiement réellement acceptés — reflète les gateways exposées par
 * GeniusPay côté merchantgo (wave / orange_money / mtn_money / card). Ne pas
 * ajouter PayPal, Apple Pay ou Moov tant qu'ils ne sont pas câblés côté
 * merchantgo : afficher un logo pour un moyen non fonctionnel trompe le client.
 */
const METHODS = [
  { label: 'Wave', bg: '#1DC9DC', fg: '#ffffff', img: '/icons/wave.png' },
  { label: 'Orange Money', bg: '#FF7900', fg: '#ffffff', img: '/icons/orange.png' },
  { label: 'MTN MoMo', bg: '#FFCC00', fg: '#111111', img: '/icons/mtn.png' },
]

/** Libellés des moyens de paiement, pour les phrases du type « Payable par … ». */
export function METHOD_LABELS(codEnabled?: boolean): string[] {
  return [...METHODS.map(m => m.label), 'carte bancaire', ...(codEnabled ? ['paiement à la livraison'] : [])]
}

export function PaymentMethods({ codEnabled }: { codEnabled?: boolean }) {
  return (
    <div>
      <p className="mb-2 text-[12.5px] text-muted">Moyens de paiement acceptés</p>
      <div className="flex flex-wrap items-center gap-2">
        {METHODS.map(m => (
          <span
            key={m.label}
            title={m.label}
            className="flex h-6 items-center rounded border border-border px-2 text-[11px] font-semibold"
            style={{ background: m.bg, color: m.fg }}
          >
            <img src={m.img} alt={m.label} className="h-4" />
          </span>
        ))}
        <span title="Carte bancaire" className="flex h-6 items-center gap-1 rounded border border-border bg-surface px-2 text-[11px] font-semibold text-ink">
          <img src="/icons/cd.png" alt="Carte bancaire" className="h-4" />
        </span>
        {codEnabled && (
          <span title="Paiement à la livraison" className="flex h-6 items-center gap-1 rounded border border-border bg-surface px-2 text-[11px] font-semibold text-ink">
            <img src="/icons/cod.png" alt="Paiement à la livraison" className="h-4" />
          </span>
        )}
      </div>
    </div>
  )
}
