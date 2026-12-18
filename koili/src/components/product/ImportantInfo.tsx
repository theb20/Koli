import { useSiteSettings } from '../../hooks/useSiteSettings'

/**
 * Informations importantes (sécurité, vendeur). Rendu sans titre : la section
 * dépliable qui l'englobe porte déjà le titre.
 */
export function ImportantInfo() {
  const settings = useSiteSettings()

  return (
    <div className="max-w-3xl space-y-6 text-sm leading-relaxed text-muted">
      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink">Avertissement de sécurité</p>
        <ul className="list-inside list-disc space-y-1">
          <li>Vérifiez l'intégrité de l'emballage à la réception.</li>
          <li>Tenez hors de portée des enfants si le produit comporte de petites pièces.</li>
          <li>Respectez les consignes d'usage indiquées sur l'emballage ou la notice du fabricant.</li>
        </ul>
      </div>

      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink">Informations sur le vendeur</p>
        <p>Skignas SAS — {settings.address}</p>
        <p>
          Contact :{' '}
          <a href={`mailto:${settings.supportEmail}`} className="underline underline-offset-2 hover:text-ink">
            {settings.supportEmail}
          </a>
        </p>
      </div>
    </div>
  )
}
