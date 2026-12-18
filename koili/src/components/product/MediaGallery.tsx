import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Heart, X, ZoomIn } from 'lucide-react'
import { focusRing } from './ui'

/**
 * Galerie de la fiche produit : vignettes verticales de 64 px, image principale
 * collante, agrandissement ×2 au survol du curseur et visionneuse plein écran
 * au clic (Échap ferme, ←/→ naviguent, défilement de la page bloqué).
 */
export function MediaGallery({ images, name, wished, onToggleWish }: {
  images: readonly string[]
  name: string
  wished: boolean
  onToggleWish: () => void
}) {
  // Le contrat d'API complète les images à 4 en dupliquant la première : on ne
  // garde que les photos réellement distinctes pour ne pas afficher de doublons.
  const photos = images.filter(Boolean).filter((url, i, all) => all.indexOf(url) === i)
  const [view, setView] = useState(0)
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null)
  const [lightbox, setLightbox] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const thumbs = useRef<HTMLUListElement>(null)
  const closeBtn = useRef<HTMLButtonElement>(null)

  const many = photos.length > 1
  const current = photos[Math.min(view, Math.max(0, photos.length - 1))]
  const step = useCallback(
    (d: number) => setView(i => (i + d + photos.length) % photos.length),
    [photos.length],
  )

  useEffect(() => {
    if (!lightbox) return
    closeBtn.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(false)
      if (e.key === 'ArrowRight') step(1)
      if (e.key === 'ArrowLeft') step(-1)
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [lightbox, step])

  const onMove = (e: React.MouseEvent) => {
    const box = frame.current?.getBoundingClientRect()
    if (!box) return
    setZoom({ x: ((e.clientX - box.left) / box.width) * 100, y: ((e.clientY - box.top) / box.height) * 100 })
  }

  // Flèches haut/bas dans la colonne de vignettes.
  const onThumbKey = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const next = (view + d + photos.length) % photos.length
    setView(next)
    thumbs.current?.querySelectorAll('button')[next]?.focus()
  }

  return (
    <div className="self-start lg:sticky lg:top-4">
      <div className="flex gap-3">
        {many && (
          <ul ref={thumbs} onKeyDown={onThumbKey} aria-label="Photos du produit"
            className="hidden max-h-[456px] w-16 shrink-0 flex-col gap-2 overflow-y-auto sm:flex">
            {photos.map((url, i) => (
              <li key={url}>
                <button type="button"
                  onMouseEnter={() => setView(i)} onFocus={() => setView(i)} onClick={() => setView(i)}
                  aria-current={view === i} aria-label={`Photo ${i + 1}`}
                  className={`flex h-16 w-16 items-center justify-center overflow-hidden rounded-md bg-base transition ${focusRing} ${
                    view === i ? 'border-2 border-ink' : 'border border-border hover:border-muted'
                  }`}>
                  <img src={url} alt="" loading="lazy" className="h-full w-full object-contain p-1" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="relative min-w-0 flex-1">
          <div ref={frame} onMouseMove={current ? onMove : undefined} onMouseLeave={() => setZoom(null)}
            className="relative flex aspect-square items-center justify-center overflow-hidden rounded-2xl bg-base">
            {current ? (
              <button type="button" onClick={() => setLightbox(true)} aria-label="Agrandir la photo"
                className={`h-full w-full cursor-zoom-in ${focusRing}`}>
                <img src={current} alt={name} fetchPriority="high"
                  style={zoom ? { transform: 'scale(2)', transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined}
                  className="h-full w-full object-contain p-6 transition-transform duration-150 motion-reduce:transform-none" />
              </button>
            ) : (
              <span className="text-sm text-muted">Photo indisponible</span>
            )}

            {many && (
              <>
                <button type="button" onClick={() => step(-1)} aria-label="Photo précédente"
                  className={`absolute left-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-ink shadow-md transition hover:bg-base ${focusRing}`}>
                  <ChevronLeft size={18} aria-hidden="true" />
                </button>
                <button type="button" onClick={() => step(1)} aria-label="Photo suivante"
                  className={`absolute right-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-ink shadow-md transition hover:bg-base ${focusRing}`}>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
                <span className="absolute bottom-3 right-3 rounded-full bg-ink/80 px-2.5 py-0.5 text-[11px] font-medium text-white">
                  {view + 1} / {photos.length}
                </span>
              </>
            )}

            {/* Indice d'agrandissement : sans survol sur écran tactile, il ne sert qu'à partir des grands écrans. */}
            {current && (
              <span className="pointer-events-none absolute bottom-3 left-3 hidden items-center gap-1 rounded-full bg-surface/90 px-2.5 py-0.5 text-[11px] text-muted sm:inline-flex">
                <ZoomIn size={11} aria-hidden="true" /> Survolez pour zoomer
              </span>
            )}
          </div>

          <button type="button" onClick={onToggleWish} aria-pressed={wished}
            aria-label={wished ? 'Retirer de mes articles gardés de côté' : 'Garder cet article de côté'}
            title={wished ? 'Retirer de mes articles gardés de côté' : 'Garder cet article de côté'}
            className={`absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-surface text-ink shadow-md transition hover:bg-base ${focusRing}`}>
            <Heart size={18} aria-hidden="true" className={wished ? 'fill-red-600 text-red-600' : ''} />
          </button>
        </div>
      </div>

      {lightbox && current && (
        <div role="dialog" aria-modal="true" aria-label="Photos du produit"
          className="fixed inset-0 z-50 flex flex-col bg-ink/95">
          <div className="flex items-center justify-between px-4 py-3 text-white">
            <p className="truncate text-[14px] font-medium">{name}</p>
            <button ref={closeBtn} type="button" onClick={() => setLightbox(false)} aria-label="Fermer"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
              <X size={22} aria-hidden="true" />
            </button>
          </div>

          <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
            <img src={current} alt={name} className="max-h-full max-w-full object-contain" />
            {many && (
              <>
                <button type="button" onClick={() => step(-1)} aria-label="Photo précédente"
                  className="absolute left-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-ink hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
                <button type="button" onClick={() => step(1)} aria-label="Photo suivante"
                  className="absolute right-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-ink hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          {many && (
            <ul className="flex justify-center gap-2 overflow-x-auto px-4 pb-5">
              {photos.map((url, i) => (
                <li key={url}>
                  <button type="button" onClick={() => setView(i)} aria-current={view === i} aria-label={`Photo ${i + 1}`}
                    className={`flex h-14 w-14 items-center justify-center overflow-hidden rounded-md bg-white/10 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                      view === i ? 'border-2 border-deal' : 'border border-white/30 hover:border-white/60'
                    }`}>
                    <img src={url} alt="" loading="lazy" className="h-full w-full object-contain p-1" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
