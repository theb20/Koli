import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { PageMeta } from '../components/seo/PageMeta'
import { useCart } from '../contexts/CartContext'
import { useAuth } from '../contexts/AuthContext'
import {
  fetchProduct, fetchProducts, fetchReviews,
  mapApiProduct, toggleWishlist,
} from '../lib/api'
import { fmt, mapReview, type Product } from '../components/product/types'
import { ProductHeader } from '../components/product/ProductHeader'
import { MediaGallery } from '../components/product/MediaGallery'
import { BuyBox } from '../components/product/BuyBox'
import { ProductCarousel } from '../components/product/ProductCarousel'
import { ProductSections } from '../components/product/ProductSections'
import { StickyBuyBar } from '../components/product/StickyBuyBar'
import { FloatingActions } from '../components/product/FloatingActions'

export default function ProductPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { token, isAuthenticated } = useAuth()
  const { addItem } = useCart()

  /* ── Data fetching ── */
  const { data: productData, isLoading, isError } = useQuery({
    queryKey: ['product', id],
    queryFn:  () => fetchProduct(id!, token),
    enabled:  !!id,
  })

  const product    = productData?.data?.product ? mapApiProduct(productData.data.product) : null
  const inWishlist = productData?.data?.inWishlist ?? false

  const { data: reviewsData } = useQuery({
    queryKey: ['reviews', id ? Number(id) : 0],
    queryFn:  () => fetchReviews(id!),
    enabled:  !!id,
  })

  const { data: relatedData } = useQuery({
    queryKey: ['products-related', product?.category],
    queryFn:  () => fetchProducts({ category: product?.category, limit: 8 }, token),
    enabled:  !!product?.category,
  })

  const { data: recommendedData } = useQuery({
    queryKey: ['products-recommended'],
    queryFn:  () => fetchProducts({ sort: 'popular', limit: 10 }, token),
  })

  const { data: storeData } = useQuery({
    queryKey: ['products-store', product?.store?.id],
    queryFn:  () => fetchProducts({ storeId: product!.store!.id, limit: 10 }, token),
    enabled:  !!product?.store?.id,
  })

  const reviews = (reviewsData?.data.reviews ?? []).map(mapReview)
  const similar = (productData?.data?.similar ?? []).map(mapApiProduct).filter(p => p.id !== product?.id)
  const related: Product[] = similar.length
    ? similar
    : (relatedData?.data.products ?? []).map(mapApiProduct).filter(p => p.id !== product?.id)
  const recommended: Product[] = (recommendedData?.data.products ?? [])
    .map(mapApiProduct)
    .filter(p => p.id !== product?.id)
  const fromStore: Product[] = (storeData?.data.products ?? [])
    .map(mapApiProduct)
    .filter(p => p.id !== product?.id)

  /* ── Local state ── */
  const [qty, setQty]             = useState(1)
  const [withAssistance, setWithAssistance] = useState(false)
  const [wished, setWished]       = useState(inWishlist)
  const [addedCart, setAddedCart] = useState(false)
  const [color, setColor]         = useState(0)
  const [variantId, setVariantId] = useState<number | null>(null)
  const [stickyVisible, setStickyVisible] = useState(false)
  // Jeton envoyé aux sections : le lien « N avis » de l'en-tête déplie la
  // section Avis et y amène le lecteur.
  const [openReviews, setOpenReviews] = useState<{ at: number } | null>(null)
  // Observe le bloc d'achat lui-même : la barre collante apparaît dès qu'il
  // sort de l'écran par le haut.
  const heroRef = useRef<HTMLElement>(null)

  useEffect(() => { setWished(inWishlist) }, [inWishlist])

  // Pré-sélectionne la première variante disponible — achat/panier doivent
  // toujours viser une variante précise dès qu'il y en a (prix/stock réels).
  useEffect(() => {
    if (!product?.variants || product.variants.length === 0) return
    setVariantId(v => v ?? product.variants!.find(x => x.stock > 0)?.id ?? product.variants![0]!.id)
  }, [product?.variants])

  useEffect(() => {
    const el = heroRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => setStickyVisible(!entry.isIntersecting && entry.boundingClientRect.top < 0),
      { threshold: 0 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [product?.id])

  if (isLoading) {
    // Hauteur réservée : sans elle, le pied de page s'affiche puis est repoussé
    // par la fiche une fois chargée (saut de mise en page).
    return (
      <div role="status" className="min-h-[120vh] bg-surface px-4 py-10 sm:px-6 lg:px-12">
        <div className="mx-auto max-w-[1230px] animate-pulse">
          <div className="h-3 w-64 rounded bg-base" />
          <div className="mt-6 h-7 w-3/4 max-w-xl rounded bg-base" />
          <div className="mt-8 grid gap-8 lg:grid-cols-2">
            <div className="aspect-square rounded-2xl bg-base" />
            <div className="space-y-4">
              <div className="h-10 w-48 rounded bg-base" />
              <div className="h-24 rounded-lg bg-base" />
              <div className="h-12 rounded-md bg-base" />
            </div>
          </div>
        </div>
        <span className="sr-only">Chargement…</span>
      </div>
    )
  }

  if (isError || !product) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center bg-surface px-4">
        <div className="max-w-lg rounded-lg bg-surface p-10 text-center">
          <h1 className="text-[32px] font-bold text-ink">Produit introuvable</h1>
          <p className="mt-2 text-sm text-muted">Ce produit n'existe pas ou a été retiré du catalogue.</p>
          <button onClick={() => navigate('/catalogue')}
            className="mt-6 inline-flex h-12 items-center gap-2 rounded-md bg-deal px-5 text-[15px] font-bold text-white transition hover:brightness-95">
            Parcourir le catalogue <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
    )
  }

  const handleWish = async () => {
    if (!isAuthenticated || !token) return
    const next = !wished
    setWished(next)
    try {
      await toggleWishlist(product.id, token, !next)
    } catch {
      setWished(!next)
    }
  }

  const selectedVariant = product.variants?.find(v => v.id === variantId)

  const cartPayload = () => ({
    productId: product.id,
    variantId: selectedVariant?.id,
    variantName: selectedVariant?.name,
    name: product.name,
    brand: product.brand,
    price: selectedVariant?.price ?? product.price,
    oldPrice: selectedVariant ? undefined : product.oldPrice,
    image: product.thumbnails[0],
    color: product.colors?.[color],
    stock: (selectedVariant ? selectedVariant.stock : product.stock) ?? undefined,
    assistance: withAssistance && product.assistancePrice != null,
    assistancePrice: product.assistancePrice,
  })

  const handleAddCart = () => {
    addItem(cartPayload(), qty)
    setAddedCart(true)
    setTimeout(() => setAddedCart(false), 2200)
  }

  const handleBuyNow = () => {
    addItem(cartPayload(), qty)
    navigate('/panier')
  }

  const handleQuickAdd = (p: Product) => {
    addItem({
      productId: p.id, name: p.name, brand: p.brand, price: p.price,
      oldPrice: p.oldPrice, image: p.thumbnails[0], stock: p.stock ?? undefined,
    }, 1)
  }

  const openReviewsSection = () => setOpenReviews({ at: Date.now() })

  const variantLabel = selectedVariant?.name ?? product.colors?.[color]
  const displayPrice = selectedVariant?.price ?? product.price
  // Message de partage : nom, prix et invitation à commander — rien de plus que
  // ce que la fiche affiche déjà.
  const shareText = `Ça pourrait vous intéresser : ${product.name}, ${fmt(displayPrice)}. Commandez-le en quelques clics 👇`

  return (
    <>
      <PageMeta
        title={product.name}
        description={product.description?.slice(0, 155)}
        image={product.images[0]}
        path={`/catalogue/${product.id}`}
        type="product"
        jsonLd={[
          {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: product.name,
            image: product.images.filter(Boolean),
            description: product.description?.slice(0, 500) || product.name,
            brand: { '@type': 'Brand', name: product.brand },
            ...(product.reviews > 0 ? {
              aggregateRating: {
                '@type': 'AggregateRating',
                ratingValue: product.rating,
                reviewCount: product.reviews,
              },
            } : {}),
            offers: {
              '@type': 'Offer',
              url: `https://skignas.com/catalogue/${product.id}`,
              priceCurrency: 'XOF',
              price: product.price,
              availability: product.stock > 0
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
            },
          },
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Accueil', item: 'https://skignas.com/' },
              { '@type': 'ListItem', position: 2, name: 'Catalogue', item: 'https://skignas.com/catalogue' },
              { '@type': 'ListItem', position: 3, name: product.name, item: `https://skignas.com/catalogue/${product.id}` },
            ],
          },
        ]}
      />

      <FloatingActions onReviewsClick={openReviewsSection} />

      <div className="min-h-screen bg-surface pb-24">
        <div className="mx-auto max-w-[1230px] px-4 sm:px-6 lg:px-12">

          {/* ── 1. En-tête : fil d'Ariane, partage, marque, titre, repères, note ── */}
          <div className="pt-6">
            <ProductHeader
              product={product}
              shareUrl={window.location.href}
              shareText={shareText}
              onReviewsClick={openReviewsSection}
            />
          </div>

          {/* ── 2. Deux colonnes égales : galerie à gauche, achat à droite ── */}
          <div className="mt-6 grid items-start gap-8 lg:grid-cols-2">
            <motion.div
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            >
              <MediaGallery
                images={product.images}
                name={product.name}
                wished={wished}
                onToggleWish={handleWish}
              />
            </motion.div>

            <motion.section
              ref={heroRef}
              aria-label="Prix et commande"
              className="min-w-0"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: 0.05 }}
            >
              <BuyBox
                product={product}
                qty={qty}
                setQty={setQty}
                color={color}
                setColor={setColor}
                variantId={variantId}
                setVariantId={setVariantId}
                withAssistance={withAssistance}
                setWithAssistance={setWithAssistance}
                addedCart={addedCart}
                onAddCart={handleAddCart}
                onBuyNow={handleBuyNow}
              />
            </motion.section>
          </div>

          {/* ── 3. Produits associés ── */}
          {related.length > 0 && (
            <div className="mt-10">
              <ProductCarousel
                title="Produits associés"
                products={related}
                onQuickAdd={handleQuickAdd}
                seeAllTo={`/catalogue?cat=${product.category}`}
              />
            </div>
          )}

          {/* ── 4. Sections détaillées, dépliables ── */}
          <ProductSections
            product={product}
            reviews={reviews}
            openReviews={openReviews}
            storeProductsAnchor={fromStore.length > 0}
          />

          {/* ── 5. Autres produits du même vendeur ── */}
          {fromStore.length > 0 && (
            <div id="boutique-produits" className="mt-12 scroll-mt-24">
              <ProductCarousel
                title={`Choix de la boutique ${product.store?.name ?? ''}`}
                products={fromStore}
                onQuickAdd={handleQuickAdd}
              />
            </div>
          )}

          {recommended.length > 0 && (
            <div className="mt-12">
              <ProductCarousel
                title="Recommandé pour vous"
                products={recommended}
                onQuickAdd={handleQuickAdd}
                seeAllTo="/catalogue"
              />
            </div>
          )}
        </div>
      </div>

      {/* ── 6. Barre d'achat collante ── */}
      <StickyBuyBar
        product={product}
        visible={stickyVisible}
        variantLabel={variantLabel}
        price={displayPrice}
        stock={(selectedVariant ? selectedVariant.stock : product.stock) ?? null}
        onAddCart={handleAddCart}
        onBuyNow={handleBuyNow}
      />
    </>
  )
}
