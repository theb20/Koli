import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { focusRing } from './ui'

const VISIBLE_ROWS = 12

/**
 * Caractéristiques : tableau à deux colonnes, lignes zébrées, colonne libellé
 * à 40 %. Le contenu est rendu sans titre : la section dépliable qui l'englobe
 * porte déjà le titre « Caractéristiques ».
 */
export function SpecsTable({ specs }: { specs: { label: string; value: string }[] }) {
  const [expanded, setExpanded] = useState(false)
  const hasOverflow = specs.length > VISIBLE_ROWS
  const rows = expanded ? specs : specs.slice(0, VISIBLE_ROWS)

  if (specs.length === 0) {
    return <p className="text-sm text-muted">Aucune caractéristique renseignée pour ce produit.</p>
  }

  return (
    <div>
      <table className="w-full max-w-3xl text-left text-[14px]">
        <caption className="sr-only">Caractéristiques du produit</caption>
        <tbody>
          {rows.map((s, i) => (
            <tr key={`${s.label}-${i}`} className={i % 2 ? 'bg-surface' : 'bg-base'}>
              <th scope="row" className="w-2/5 px-3 py-2 font-medium text-muted">{s.label}</th>
              <td className="px-3 py-2 font-medium text-ink">{s.value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {hasOverflow && (
        <button type="button" onClick={() => setExpanded(e => !e)}
          className={`mt-3 inline-flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-sm font-semibold text-ink transition-colors hover:bg-base ${focusRing}`}>
          {expanded ? <>Voir moins <ChevronUp size={14} aria-hidden="true" /></> : <>Voir plus <ChevronDown size={14} aria-hidden="true" /></>}
        </button>
      )}
    </div>
  )
}
