import { MessageCircleQuestion } from 'lucide-react'

/**
 * Questions fréquentes — aucun backend ne stocke de Q&A produit aujourd'hui.
 * On affiche un état vide honnête plutôt qu'un champ de saisie qui ne pourrait
 * rien enregistrer. Rendu sans titre : la section dépliable le porte déjà.
 */
export function QnA() {
  return (
    <div className="max-w-3xl">
      <p className="mb-4 text-sm text-muted">
        Une question sur la compatibilité, les délais, la facture ou les moyens de paiement ? Contactez le service
        client, nous répondons rapidement.
      </p>
      <div className="flex flex-col items-center gap-3 rounded-lg bg-base py-10 text-center">
        <MessageCircleQuestion size={28} className="text-muted" aria-hidden="true" />
        <p className="text-sm text-muted">Aucune question publiée pour l'instant sur ce produit.</p>
      </div>
    </div>
  )
}
