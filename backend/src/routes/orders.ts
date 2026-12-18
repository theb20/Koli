import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { requireAuth, requireAdmin, optionalAuth } from '../middleware/auth'
import { validate, validateParams, validateQuery, zCuidIdParam, zPaginationQuery } from '../middleware/validate'
import { sendOrderConfirmationEmail, sendOrderStatusEmail, sendNewOrderAdminEmail, sendNewOrderMerchantEmail } from '../lib/mailer'
import { buildInvoicePdf } from '../lib/invoicePdf'
import { sendNewOrderWhatsAppNotification } from '../lib/whatsapp/newOrderNotification'
import { sendOrderStatusWhatsApp } from '../lib/whatsapp/orderStatusNotification'
import { logger } from '../lib/logger'
import { logAdminAction } from '../lib/auditLog'
import { notifyMerchantsOrderPaid, notifyMerchantsOrderDirectRefund } from '../lib/merchantWallet'
import { snapshotOrderFinancialsSafe } from '../lib/finance/snapshot'
import { getVatRatePercent } from '../lib/finance/vat'
import { requestOrderReview } from '../lib/orderReview'
import { getLoyaltySettings } from './loyalty'
import { quoteShipping } from '../lib/delivery'
import { checkLowStockAndAlert } from '../lib/lowStockAlert'
import { createGeniusPayPaymentAndWait, isMerchantgoConfigured, refreshGeniusPayPayment, refreshWinipayerPayment } from '../lib/merchantgo'
import type { Request, Response } from 'express'
import type { Order } from '@prisma/client'

const router = Router()

/* ── Helpers ─────────────────────────────────────────────────── */

function generateOrderNumber(): string {
  const d = new Date()
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const rand = Math.floor(Math.random() * 9000 + 1000)
  return `KLI-${date}-${rand}`
}

/**
 * Clause d'accès à une commande par id OU orderNumber — admin voit tout,
 * client connecté voit la sienne ou une commande invité, non connecté ne
 * voit que les commandes invité. Partagée par GET /:id, GET /:id/invoice et
 * POST /:id/verify-payment pour ne pas dupliquer la règle trois fois.
 */
export function orderOwnershipWhere(req: Request, paramId: string) {
  const isAdmin = req.user?.role === 'admin'
  return {
    AND: [
      { OR: [{ id: paramId }, { orderNumber: paramId }] },
      ...(isAdmin
        ? []
        : req.user
          ? [{ OR: [{ userId: req.user.userId }, { userId: null }] }]
          : [{ userId: null }]),
    ],
  }
}

/* ── Schemas ─────────────────────────────────────────────────── */

const createOrderSchema = z.object({
  // Infos client
  clientPrenom:    z.string().min(2),
  clientNom:       z.string().min(2),
  clientEmail:     z.string().email(),
  clientTelephone: z.string().min(8),

  // Livraison
  deliveryMethod: z.enum(['standard', 'express']),
  shippingAddress: z.object({
    ville:      z.string(),
    quartier:   z.string().optional(),
    adresse:    z.string(),
    instructions: z.string().optional(),
  }),

  // Paiement — "online" couvre Orange/MTN/Wave/carte : PayDunya présente le
  // choix de l'opérateur sur sa propre page de paiement, donc distinguer les
  // opérateurs ici n'apportait rien (les 3 anciennes valeurs déclenchaient déjà
  // exactement la même création de facture).
  paymentMethod: z.enum(['online', 'cash']),

  // Articles
  items: z.array(z.object({
    productId: z.number().int().positive(),
    /** Variante choisie — son prix/stock remplacent ceux du produit si présente */
    variantId: z.number().int().positive().optional(),
    qty:       z.number().int().positive(),
    color:     z.string().optional(),
    /** Option "Assistance technique" cochée — le prix n'est jamais pris du client */
    assistance: z.boolean().optional(),
  })).min(1, 'Le panier est vide'),

  // Promo
  promoCode: z.string().optional(),
  notes:     z.string().max(500).optional(),

  // Idempotence — même clé envoyée deux fois (double-clic, retry réseau) → même commande renvoyée
  clientRequestId: z.string().uuid().optional(),
})

/** Levée quand le stock a été vidé par une autre commande concurrente pendant la transaction. */
class StockError extends Error {
  constructor(productName: string) {
    super(`Stock insuffisant pour "${productName}"`)
  }
}

const ORDER_STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded'] as const
type OrderStatusValue = typeof ORDER_STATUSES[number]

/**
 * Applique un changement de statut de commande de façon cohérente :
 * — restitue le stock une seule fois si la commande passe à annulée/remboursée
 *   (et ne le refait pas si elle l'était déjà, pour éviter un double crédit) ;
 * — maintient paymentStatus aligné avec l'avancement. Il n'y a pas d'intégration
 *   de passerelle de paiement réelle ici : la progression du statut par un admin
 *   fait office de confirmation manuelle du paiement.
 */
/**
 * Lien de paiement GeniusPay d'une commande en ligne (via merchantgo) —
 * idempotent : merchantgo renvoie la tentative encore en attente de la
 * commande au lieu d'en ouvrir une nouvelle, donc rappeler cette fonction
 * (rejeu d'une commande déjà créée) redonne le MÊME lien. Si merchantgo/
 * GeniusPay est indisponible, la commande reste créée (dégradation).
 */
async function orderPaymentUrl(order: { id: string; orderNumber: string; total: number }): Promise<string | undefined> {
  if (!isMerchantgoConfigured()) return undefined
  try {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:5173'
    const payment = await createGeniusPayPaymentAndWait({
      orderId:     order.id,
      orderNumber: order.orderNumber,
      amount:      order.total,
      description: `Commande ${order.orderNumber} — Skignas`,
      // Les deux pointent vers la même page neutre de vérification —
      // jamais vers la page de commande directement, et jamais de
      // distinction basée sur laquelle des deux URLs GeniusPay a
      // effectivement utilisée : seul POST /:id/verify-payment fait foi.
      returnUrl:   `${frontendUrl}/paiement/verification/${order.orderNumber}`,
      cancelUrl:   `${frontendUrl}/paiement/verification/${order.orderNumber}`,
    })
    await prisma.order.update({ where: { id: order.id }, data: { geniusPayRef: payment.providerRef } })
    return payment.checkoutUrl
  } catch (err) {
    logger.error('[orders] échec création paiement GeniusPay', order.orderNumber, err)
    return undefined
  }
}

/**
 * Réponse à une commande déjà créée (même clientRequestId : double-clic,
 * retry réseau). Reprend le lien de paiement si la commande en ligne attend
 * encore son paiement — sans lui, la réponse rejouée ne redirigeait pas le
 * client vers WiniPayer.
 */
async function replyExistingOrder(res: Response, existing: Order) {
  const awaitingPayment = existing.paymentMethod !== 'cash' && existing.paymentStatus === 'pending' && existing.status !== 'cancelled'
  res.status(200).json({
    success: true,
    message: 'Commande déjà créée',
    data: {
      orderNumber:   existing.orderNumber,
      orderId:       existing.id,
      total:         existing.total,
      shippingCost:  existing.shippingCost,
      promoDiscount: existing.promoDiscount,
      pointsEarned:  existing.pointsEarned,
      paymentUrl:    awaitingPayment ? await orderPaymentUrl(existing) : undefined,
    },
  })
}

export async function applyOrderStatusChange(orderId: string, status: OrderStatusValue) {
  const result = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } })
    if (!order) return null

    const wasFinalized      = order.status === 'cancelled' || order.status === 'refunded'
    const becomingFinalized = status === 'cancelled' || status === 'refunded'

    if (becomingFinalized && !wasFinalized) {
      for (const item of order.items) {
        await tx.product.update({
          where: { id: item.productId },
          data:  { stock: { increment: item.qty }, sold: { decrement: item.qty } },
        })
      }
    }

    // Une commande liée à une transaction GeniusPay (geniusPayRef posé),
    // WiniPayer (winipayerRef — commandes créées avant la bascule) ou
    // paydunyaToken (avant WiniPayer) a son paiement suivi par la
    // passerelle — seul le webhook merchantgo (voir routes/internal.ts) fait
    // foi. Faire progresser son statut manuellement ne doit jamais la faire
    // passer "payée" par raccourci : un admin qui avance une commande par
    // erreur avant que le client ait réellement payé ne doit pas la faire
    // apparaître payée à tort.
    const gatewayTracked = !!order.geniusPayRef || !!order.winipayerRef || !!order.paydunyaToken
    const paymentStatus =
      status === 'refunded'                                                   ? 'refunded'
      : gatewayTracked                                                         ? order.paymentStatus
      : ['confirmed', 'processing', 'shipped', 'delivered'].includes(status)   ? 'paid'
      : order.paymentStatus // 'pending'/'cancelled' : ne pas inventer un statut de paiement

    // Verrouillé à la première livraison — base du calcul d'éligibilité au retour.
    const deliveredAt = status === 'delivered' && order.status !== 'delivered' ? new Date() : undefined

    const becamePaid = order.paymentStatus !== 'paid' && paymentStatus === 'paid'
    const paidAt = becamePaid ? new Date() : undefined
    const updated = await tx.order.update({ where: { id: orderId }, data: { status, paymentStatus, deliveredAt, paidAt } })
    return { updated, changed: order.status !== status, becamePaid }
  })
  if (!result) return null

  // Vient de passer payée — crédite chaque marchand concerné (commission
  // calculée côté merchantgo). Non bloquant, après coup : la commande est
  // déjà mise à jour, un incident merchantgo ne doit jamais faire échouer
  // la transition de statut elle-même.
  if (result.becamePaid) {
    notifyMerchantsOrderPaid(result.updated.id, result.updated.orderNumber, result.updated.paymentMethod).catch(() => {})
    snapshotOrderFinancialsSafe(result.updated.id)
  }

  // Première livraison → lien "Laisser un avis" (une seule fois par commande)
  if (result.changed && status === 'delivered') {
    requestOrderReview(result.updated.id).catch(() => {})
  }

  // Email + notification client à chaque changement réel de statut — non bloquant, ne doit
  // jamais faire échouer la mise à jour si l'envoi échoue. Pas de mail si le statut est
  // resté identique (ex: admin renvoie la même valeur par erreur).
  if (result.changed) {
    sendOrderStatusEmail(result.updated.clientEmail, result.updated.clientPrenom, result.updated.orderNumber, status).catch(() => {})
    sendOrderStatusWhatsApp(result.updated.clientTelephone, {
      orderNumber: result.updated.orderNumber,
      orderId:     result.updated.id,
      clientNom:   result.updated.clientPrenom,
      status,
    }).catch(() => {})
    if (result.updated.userId) {
      prisma.notification.create({
        data: {
          userId: result.updated.userId,
          type:   'order',
          title:  `Commande ${result.updated.orderNumber} mise à jour`,
          body:   `Nouveau statut : ${status}`,
          link:   `/commandes/${result.updated.orderNumber}`,
        },
      }).catch(() => {})
    }
  }

  return result.updated
}

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/shipping-quote  — Devis de livraison (panier → checkout)
   Public, sans écriture — même calcul que POST / (lib/delivery.ts), pour
   que le panier affiche le tarif réel par zone marchand avant validation.
───────────────────────────────────────────────────────────── */
const shippingQuoteSchema = z.object({
  items: z.array(z.object({ productId: z.number().int().positive(), qty: z.number().int().positive() })).min(1),
  ville: z.string().min(1),
  deliveryMethod: z.enum(['standard', 'express']),
})
router.post('/shipping-quote', validate(shippingQuoteSchema), async (req, res) => {
  try {
    const body = req.body as z.infer<typeof shippingQuoteSchema>
    const products = await prisma.product.findMany({
      where: { id: { in: body.items.map(i => i.productId) }, isActive: true },
      select: { id: true, storeId: true, price: true },
    })

    const quote = await quoteShipping(
      body.items.map(item => {
        const p = products.find(p => p.id === item.productId)
        return { storeId: p?.storeId ?? null, price: p?.price ?? 0, qty: item.qty }
      }),
      body.ville,
      body.deliveryMethod,
    )

    res.json({
      success: true,
      data: {
        shippingCost: quote.cost,
        codAvailable: quote.codAllowed,
        deliverable: quote.unmatchedStoreIds.length === 0,
      },
    })
  } catch (err) {
    logger.error('[orders/shipping-quote]', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders  — Créer une commande
───────────────────────────────────────────────────────────── */
router.post('/', optionalAuth, validate(createOrderSchema), async (req, res) => {
  try {
    const body = req.body as z.infer<typeof createOrderSchema>

    // 0. Vérifier que l'utilisateur n'est pas banni
    if (req.user) {
      const account = await prisma.user.findUnique({
        where: { id: req.user.userId },
        select: { isBanned: true },
      })
      if (account?.isBanned) {
        res.status(403).json({ success: false, message: 'Votre compte est suspendu. Contactez le support.' })
        return
      }
    }

    // 0bis. Le paiement à la livraison peut être désactivé par l'admin (Réglages)
    //       — vérifié côté serveur, pas seulement masqué côté frontend.
    if (body.paymentMethod === 'cash') {
      const settings = await prisma.siteSettings.upsert({
        where: { id: 1 }, update: {}, create: { id: 1 }, select: { codEnabled: true },
      })
      if (!settings.codEnabled) {
        res.status(400).json({ success: false, message: 'Le paiement à la livraison n\'est plus disponible. Merci de payer en ligne.' })
        return
      }
    }

    // 0ter. Idempotence — requête déjà traitée (double-clic, retry réseau) → renvoyer la commande existante
    if (body.clientRequestId) {
      const existing = await prisma.order.findUnique({ where: { clientRequestId: body.clientRequestId } })
      if (existing) {
        await replyExistingOrder(res, existing)
        return
      }
    }

    // 1. Récupérer les produits (infos affichage + pré-vérification amicale du stock)
    const productIds = body.items.map(i => i.productId)
    const products   = await prisma.product.findMany({
      where: { id: { in: productIds }, isActive: true },
      include: { images: { take: 1, orderBy: { position: 'asc' } } },
    })

    if (products.length !== productIds.length) {
      res.status(400).json({ success: false, message: 'Un ou plusieurs produits sont introuvables' })
      return
    }

    // Variantes demandées — prix/stock remplacent ceux du produit pour la ligne concernée.
    const variantIds = body.items.map(i => i.variantId).filter((id): id is number => id != null)
    const variants   = variantIds.length
      ? await prisma.productVariant.findMany({ where: { id: { in: variantIds }, isActive: true } })
      : []
    for (const item of body.items) {
      if (item.variantId == null) continue
      const v = variants.find(v => v.id === item.variantId)
      if (!v || v.productId !== item.productId) {
        res.status(400).json({ success: false, message: 'Variante introuvable pour ce produit' })
        return
      }
    }

    /** Prix/stock effectifs d'une ligne — ceux de la variante choisie si elle existe, sinon ceux du produit. */
    const lineOf = (item: { productId: number; variantId?: number }) => {
      const p = products.find(p => p.id === item.productId)!
      const v = item.variantId != null ? variants.find(v => v.id === item.variantId) : undefined
      return { product: p, variant: v, price: v?.price ?? p.price, stock: v?.stock ?? p.stock, label: v ? `${p.name} — ${v.name}` : p.name }
    }

    // Pré-vérification — message amical immédiat. Le garde-fou réel (contre les accès
    // concurrents) est la décrémentation atomique faite plus bas, dans la transaction.
    for (const item of body.items) {
      const { stock, label } = lineOf(item)
      if (stock === 0) {
        res.status(400).json({ success: false, message: `"${label}" est en rupture de stock` })
        return
      }
      if (stock < item.qty) {
        res.status(400).json({ success: false, message: `Stock insuffisant pour "${label}" (disponible: ${stock})` })
        return
      }
    }

    // 1bis. Option "Assistance technique" — refusée si l'admin l'a désactivée
    //       entre-temps (panier ancien) plutôt que facturée ou ignorée en silence.
    for (const item of body.items) {
      if (!item.assistance) continue
      const p = products.find(p => p.id === item.productId)!
      if (!p.assistanceEnabled || p.assistancePrice == null) {
        res.status(400).json({ success: false, message: `L'assistance technique n'est plus disponible pour "${p.name}". Décochez-la dans votre panier.` })
        return
      }
    }

    // 2. Calculer les totaux
    const subtotal = body.items.reduce((sum, item) => sum + lineOf(item).price * item.qty, 0)

    // Assistance : un prix fixe par ligne (pas par unité), relu en base.
    // Hors subtotal — la livraison gratuite et le code promo ne portent que
    // sur les produits — mais soumis à la TVA et inclus dans le total payé.
    const assistanceTotal = body.items.reduce((sum, item) => {
      const p = products.find(p => p.id === item.productId)!
      return sum + (item.assistance ? p.assistancePrice ?? 0 : 0)
    }, 0)

    // Livraison : tarif par zone marchand quand la boutique en a défini
    // (voir lib/delivery.ts) — sinon tarif plateforme historique (gratuite
    // dès 25 000 FCFA en standard, 3 500 FCFA en express). Une boutique dont
    // les zones existent mais ne couvrent pas la ville choisie ne livre pas
    // là : on refuse la commande plutôt que de facturer un tarif au hasard.
    const shippingQuote = await quoteShipping(
      body.items.map(item => {
        const { product, price } = lineOf(item)
        return { storeId: product.storeId, price, qty: item.qty }
      }),
      body.shippingAddress.ville,
      body.deliveryMethod,
    )
    if (shippingQuote.unmatchedStoreIds.length > 0) {
      res.status(400).json({ success: false, message: `Un ou plusieurs vendeurs de votre panier ne livrent pas à "${body.shippingAddress.ville}".` })
      return
    }
    if (body.paymentMethod === 'cash' && !shippingQuote.codAllowed) {
      res.status(400).json({ success: false, message: "Le paiement à la livraison n'est pas disponible pour cette adresse avec les articles de votre panier." })
      return
    }
    const shippingCost = shippingQuote.cost

    // 3. Taux de TVA par défaut (source unique : lib/finance/vat.ts)
    const taxRatePercent = await getVatRatePercent()
    const taxAmount      = Math.round((subtotal + assistanceTotal) * taxRatePercent / 100)

    const { loyaltyEnabled } = await getLoyaltySettings()

    // 4. Valider le code promo (lecture) — l'application définitive (et le contrôle du
    //    quota d'utilisation contre les accès concurrents) se fait dans la transaction plus bas.
    let promoDiscount = 0
    let validatedCode: string | null = null
    let promoId: number | null = null
    let promoMaxUses: number | null = null
    if (body.promoCode) {
      const now = new Date()
      const promo = await prisma.promoCode.findFirst({
        where: {
          code:     body.promoCode.toUpperCase(),
          isActive: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      })
      const quotaOk = !promo || promo.maxUses == null || promo.usedCount < promo.maxUses
      if (promo && quotaOk && subtotal >= promo.minOrder) {
        promoDiscount = promo.type === 'percent'
          ? Math.round(subtotal * promo.value / 100)
          : promo.value
        validatedCode = promo.code
        promoId       = promo.id
        promoMaxUses  = promo.maxUses
      }
    }

    // Points gagnés : 1 point par 100 FCFA dépensés (calcul optimiste, ajusté si la promo est perdue dans la course)
    const orderNumber = generateOrderNumber()

    // 5. Transaction — décrémentation de stock + réservation du code promo + création de la
    //    commande sont tout-ou-rien : soit tout réussit ensemble, soit rien n'est appliqué.
    const order = await prisma.$transaction(async (tx) => {
      // Décrémentation atomique du stock — la vraie garantie contre la survente.
      // "stock >= qty" et la décrémentation se font dans la même requête ; Postgres sérialise
      // les accès concurrents sur la même ligne, donc deux commandes ne peuvent jamais toutes
      // les deux réussir sur le dernier exemplaire disponible.
      for (const item of body.items) {
        if (item.variantId != null) {
          // Le vrai garde-fou porte sur la variante — Product.stock n'est
          // décrémenté qu'en miroir (affichage catalogue), sans son propre
          // gte : une dérive éventuelle y reste cosmétique, jamais une survente.
          const updated = await tx.productVariant.updateMany({
            where: { id: item.variantId, stock: { gte: item.qty } },
            data:  { stock: { decrement: item.qty } },
          })
          if (updated.count === 0) throw new StockError(lineOf(item).label)
          await tx.product.update({
            where: { id: item.productId },
            data:  { stock: { decrement: item.qty }, sold: { increment: item.qty } },
          })
          continue
        }
        const updated = await tx.product.updateMany({
          where: { id: item.productId, stock: { gte: item.qty } },
          data:  { stock: { decrement: item.qty }, sold: { increment: item.qty } },
        })
        if (updated.count === 0) {
          const p = products.find(pr => pr.id === item.productId)
          throw new StockError(p?.name ?? String(item.productId))
        }
      }

      // Réservation atomique du code promo — même logique que le stock : si un autre client
      // a épuisé le quota entre-temps, on annule juste la remise (pas toute la commande).
      let finalPromoDiscount = promoDiscount
      let finalPromoCode     = validatedCode
      if (promoId !== null) {
        const promoUpdate = await tx.promoCode.updateMany({
          where: {
            id: promoId,
            ...(promoMaxUses != null ? { usedCount: { lt: promoMaxUses } } : {}),
          },
          data: { usedCount: { increment: 1 } },
        })
        if (promoUpdate.count === 0) {
          finalPromoDiscount = 0
          finalPromoCode     = null
        }
      }

      const finalTotal        = subtotal + assistanceTotal + taxAmount - finalPromoDiscount + shippingCost
      const finalPointsEarned = (req.user?.userId && loyaltyEnabled) ? Math.floor(finalTotal / 100) : 0

      return tx.order.create({
        data: {
          orderNumber,
          clientRequestId: body.clientRequestId,
          userId:          req.user?.userId ?? null,
          clientPrenom:    body.clientPrenom,
          clientNom:       body.clientNom,
          clientEmail:     body.clientEmail,
          clientTelephone: body.clientTelephone,
          deliveryMethod:  body.deliveryMethod,
          shippingAddress: JSON.stringify(body.shippingAddress),
          shippingCost,
          paymentMethod:   body.paymentMethod,
          subtotal,
          assistanceTotal,
          taxRate:         taxRatePercent,
          taxAmount,
          promoCode:       finalPromoCode,
          promoDiscount:   finalPromoDiscount,
          pointsEarned:    finalPointsEarned,
          total:           finalTotal,
          notes:           body.notes,
          items: {
            create: body.items.map(item => {
              const { product: p, variant: v, price } = lineOf(item)
              return {
                productId: p.id,
                variantId: v?.id,
                variantName: v?.name,
                name:      p.name,
                brand:     p.brand,
                price,
                qty:       item.qty,
                image:     p.images[0]?.url ?? '',
                color:     item.color,
                assistance:      !!item.assistance,
                assistancePrice: item.assistance ? p.assistancePrice ?? 0 : 0,
              }
            }),
          },
        },
        include: { items: true },
      })
    })

    // 5bis. Alerte stock bas — après coup, jamais bloquant pour la commande déjà créée.
    for (const item of body.items) {
      checkLowStockAndAlert(item.productId, item.variantId ?? null).catch(() => {})
    }

    // 6a. Fidélité : créditer les points réellement gagnés (après résolution de la promo)
    if (req.user?.userId && order.pointsEarned > 0) {
      await Promise.all([
        prisma.user.update({ where: { id: req.user.userId }, data: { loyaltyPoints: { increment: order.pointsEarned } } }),
        prisma.pointTransaction.create({
          data: { userId: req.user.userId, orderId: order.id, type: 'earn', points: order.pointsEarned, note: `Gagnés sur commande ${orderNumber}` },
        }),
      ])
    }

    // 6b. Notification en base (si utilisateur connecté)
    if (req.user?.userId) {
      const notifLines = [`Votre commande ${orderNumber} a bien été reçue.`]
      if (order.pointsEarned > 0) notifLines.push(`+${order.pointsEarned} points Skignas crédités !`)
      await prisma.notification.create({
        data: {
          userId: req.user.userId,
          type:   'order',
          title:  'Commande reçue',
          body:   notifLines.join(' '),
          link:   `/commandes/${orderNumber}`,
        },
      })
    }

    // 6c. Sauvegarder l'adresse de livraison dans le carnet d'adresses si elle est nouvelle —
    //     évite les doublons en comparant ville + adresse + téléphone (normalisés).
    if (req.user?.userId) {
      try {
        const norm = (s: string) => s.trim().toLowerCase()
        const existingAddresses = await prisma.address.findMany({ where: { userId: req.user.userId } })
        const isDuplicate = existingAddresses.some(a =>
          norm(a.ville) === norm(body.shippingAddress.ville) &&
          norm(a.adresse) === norm(body.shippingAddress.adresse) &&
          norm(a.telephone) === norm(body.clientTelephone)
        )
        if (!isDuplicate) {
          await prisma.address.create({
            data: {
              userId:    req.user.userId,
              label:     'Autre',
              prenom:    body.clientPrenom,
              nom:       body.clientNom,
              telephone: body.clientTelephone,
              ville:     body.shippingAddress.ville,
              quartier:  body.shippingAddress.quartier,
              adresse:   body.shippingAddress.adresse,
              isDefault: existingAddresses.length === 0,
            },
          })
        }
      } catch (err) {
        logger.error('[orders] échec sauvegarde adresse auto', err) // non bloquant
      }
    }

    // 6d. Notifier les administrateurs — bulle in-app + email(s) configurés dans les paramètres.
    //     Ne bloque jamais la réponse au client si ça échoue.
    ;(async () => {
      try {
        const admins = await prisma.user.findMany({ where: { role: 'admin' }, select: { id: true } })
        if (admins.length > 0) {
          await prisma.notification.createMany({
            data: admins.map(a => ({
              userId: a.id,
              type:   'order',
              title:  'Nouvelle commande',
              body:   `${body.clientPrenom} ${body.clientNom} · ${order.total.toLocaleString('fr-FR')} FCFA · ${orderNumber}`,
              link:   `/orders/${order.id}`,
            })),
          })
        }

        const settings = await prisma.siteSettings.findUnique({ where: { id: 1 }, select: { orderNotifyEmails: true, whatsappNumber: true } })
        const recipients = (settings?.orderNotifyEmails ?? '').split(',').map(e => e.trim()).filter(Boolean)
        await Promise.allSettled(recipients.map(email => sendNewOrderAdminEmail(email, {
          orderNumber,
          clientNom:       `${body.clientPrenom} ${body.clientNom}`,
          clientTelephone: body.clientTelephone,
          clientEmail:     body.clientEmail,
          items:           order.items.map(i => ({ name: i.name, qty: i.qty, price: i.price })),
          total:           order.total,
          paymentMethod:   body.paymentMethod,
          deliveryMethod:  body.deliveryMethod,
          orderId:         order.id,
        })))

        // Notification WhatsApp équipe — best-effort, silencieuse tant que
        // WHATSAPP_ACCESS_TOKEN/WHATSAPP_PHONE_NUMBER_ID ne sont pas configurés.
        if (settings?.whatsappNumber) {
          sendNewOrderWhatsAppNotification(settings.whatsappNumber, {
            orderNumber,
            orderId:         order.id,
            clientNom:       `${body.clientPrenom} ${body.clientNom}`,
            clientTelephone: body.clientTelephone,
            total:           order.total,
            paymentMethod:   body.paymentMethod,
          }).catch(err => logger.error('[orders] échec notification WhatsApp', err))
        }
      } catch (err) {
        logger.error('[orders] échec notification admin', err) // non bloquant
      }
    })()

    // 6e. Notifier le(s) marchand(s) concerné(s) — un marchand n'est alerté que pour SES
    //     propres produits dans la commande, sans identité/coordonnées du client : la
    //     commande complète ne lui est communiquée qu'après confirmation du paiement
    //     (côté koli-marchand), cette notification n'est qu'une alerte de nouvelle activité.
    ;(async () => {
      try {
        const storeIds = [...new Set(products.map(p => p.storeId).filter((id): id is number => id != null))]
        if (storeIds.length === 0) return

        const stores = await prisma.sellerStore.findMany({
          where:   { id: { in: storeIds } },
          select:  { id: true, userId: true, user: { select: { email: true } } },
        })

        const storeItemCounts = new Map<number, number>()
        for (const store of stores) {
          const storeItems = body.items.filter(item => {
            const p = products.find(pr => pr.id === item.productId)
            return p?.storeId === store.id
          })
          storeItemCounts.set(store.id, storeItems.reduce((sum, i) => sum + i.qty, 0))
        }

        const notifData = stores.map(store => ({
          userId: store.userId,
          type:   'order',
          title:  'Nouvelle commande reçue',
          body:   `${storeItemCounts.get(store.id)} article${(storeItemCounts.get(store.id) ?? 0) > 1 ? 's' : ''} · ${orderNumber}`,
          link:   `/commandes`,
        }))

        if (notifData.length > 0) {
          await prisma.notification.createMany({ data: notifData })
        }

        // Email en plus de la notification in-app — même contenu minimal,
        // non bloquant individuellement par boutique.
        await Promise.allSettled(stores.map(store => sendNewOrderMerchantEmail(store.user.email, {
          orderNumber,
          itemCount: storeItemCounts.get(store.id) ?? 0,
        })))
      } catch (err) {
        logger.error('[orders] échec notification marchand', err) // non bloquant
      }
    })()

    // 7. Email de confirmation (sans bloquer) — uniquement pour "cash" :
    //    rien à attendre, le paiement se fait à la livraison. Pour "online",
    //    envoyer "commande confirmée" maintenant serait mensonger (le client
    //    n'a encore rien payé, le lien WiniPayer n'est même pas créé) : cet
    //    email part plutôt depuis routes/internal.ts, une fois le paiement
    //    réellement confirmé par la passerelle.
    if (body.paymentMethod === 'cash') {
      sendOrderConfirmationEmail(body.clientEmail, {
        orderNumber,
        prenom:        body.clientPrenom,
        items:         order.items.map(i => ({ name: i.name, qty: i.qty, price: i.price })),
        subtotal,
        assistanceTotal,
        shippingCost,
        promoDiscount: order.promoDiscount,
        total:         order.total,
        paymentMethod: body.paymentMethod,
        deliveryMethod: body.deliveryMethod,
      }).catch(() => {})
    }

    // 8. Paiement en ligne WiniPayer (orange/mtn/wave/carte), via merchantgo
    //    (toute la logique de paiement y vit désormais — voir
    //    order_payment_architecture) — crée le lien de paiement et renvoie
    //    l'URL au client, qui y est redirigé. "cash" reste inchangé
    //    (paiement à la livraison). Si merchantgo/WiniPayer n'est pas
    //    configuré ou échoue, la commande reste créée quand même (stock déjà
    //    réservé plus haut) — dégradation, pas d'échec de toute la commande
    //    pour un incident côté prestataire de paiement. PayDunya reste dans
    //    le code (désactivé, isPaydunyaConfigured non appelé ici) comme
    //    filet de secours en cas de bascule arrière.
    const paymentUrl = body.paymentMethod !== 'cash' ? await orderPaymentUrl(order) : undefined

    res.status(201).json({
      success: true,
      message: 'Commande créée avec succès',
      data: {
        orderNumber:     order.orderNumber,
        orderId:         order.id,
        total:           order.total,
        shippingCost:    order.shippingCost,
        promoDiscount:   order.promoDiscount,
        pointsEarned:    order.pointsEarned,
        paymentUrl,
      },
    })
  } catch (err) {
    if (err instanceof StockError) {
      res.status(400).json({ success: false, message: err.message })
      return
    }
    // Idempotence : deux requêtes concurrentes avec la même clientRequestId — la seconde
    // percute la contrainte unique plutôt que le pré-check (fenêtre de course très étroite).
    if (err && typeof err === 'object' && 'code' in err && err.code === 'P2002') {
      const clientRequestId = (req.body as { clientRequestId?: string }).clientRequestId
      const existing = clientRequestId
        ? await prisma.order.findUnique({ where: { clientRequestId } })
        : null
      if (existing) {
        await replyExistingOrder(res, existing)
        return
      }
    }
    logger.error(err)
    res.status(500).json({ success: false, message: 'Erreur lors de la création de la commande' })
  }
})

/* ─────────────────────────────────────────────────────────────
   GET /api/orders  — Mes commandes
───────────────────────────────────────────────────────────── */
const myOrdersQuerySchema = zPaginationQuery.extend({
  limit:  z.coerce.number().int().positive().max(100).optional().default(10),
  status: z.string().max(20).optional(),
})

router.get('/', requireAuth, validateQuery(myOrdersQuerySchema), async (req, res) => {
  try {
    const { page, limit, status } = req.query as unknown as z.infer<typeof myOrdersQuerySchema>

    const where = {
      userId: req.user!.userId,
      ...(status ? { status } : {}),
    }

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          items: {
            select: { id: true, name: true, qty: true, price: true, image: true },
          },
        },
      }),
    ])

    res.json({
      success: true,
      data: {
        orders,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
    })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   GET /api/orders/admin/all  [ADMIN]
   ⚠️  DOIT être déclaré AVANT /:id pour ne pas être masqué
───────────────────────────────────────────────────────────── */
const ordersAdminQuerySchema = zPaginationQuery.extend({
  // 200, pas 100 : le dashboard admin (DashboardPage.tsx) charge jusqu'à
  // 200 commandes pour calculer ses statistiques agrégées.
  limit:  z.coerce.number().int().positive().max(200).optional().default(20),
  status: z.string().max(20).optional(),
  q:      z.string().max(200).optional(),
  // 'merchant' = contient au moins un produit d'une boutique marchand
  // (Product.storeId non nul) ; 'direct' = uniquement des produits du
  // catalogue Skignas (aucun storeId) ; absent/'all' = pas de filtre.
  source: z.enum(['merchant', 'direct']).optional(),
  // Vue « corbeille » — n'affiche que les commandes supprimées (deletedAt
  // renseigné) au lieu de les exclure comme en usage normal.
  deleted: z.coerce.boolean().optional().default(false),
})

router.get('/admin/all', requireAdmin, validateQuery(ordersAdminQuerySchema), async (req, res) => {
  try {
    const { page, limit, status, q, source, deleted } = req.query as unknown as z.infer<typeof ordersAdminQuerySchema>

    const where = {
      deletedAt: deleted ? { not: null } : null,
      ...(status ? { status } : {}),
      ...(q ? { OR: [
        { orderNumber: { contains: q } },
        { clientEmail: { contains: q } },
        { clientTelephone: { contains: q } },
      ] } : {}),
      ...(source === 'merchant' ? { items: { some: { product: { storeId: { not: null } } } } } : {}),
      ...(source === 'direct'   ? { items: { none: { product: { storeId: { not: null } } } } } : {}),
    }

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where, orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit, take: limit,
        include: {
          items: {
            select: { name: true, qty: true, image: true, product: { select: { storeId: true } } },
          },
        },
      }),
    ])

    // Une seule requête pour résoudre les noms de boutique de tous les
    // storeId vus sur cette page, plutôt qu'une par commande.
    const storeIds = [...new Set(orders.flatMap(o => o.items.map(i => i.product.storeId).filter((id): id is number => id != null)))]
    const stores = storeIds.length > 0
      ? await prisma.sellerStore.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } })
      : []
    const storeNameById = new Map(stores.map(s => [s.id, s.name]))

    // Résolution du nom de l'admin ayant supprimé — uniquement pertinent sur
    // la vue corbeille, pas de coût supplémentaire sur le listing normal.
    const deletedByIds = deleted ? [...new Set(orders.map(o => o.deletedBy).filter((id): id is string => id != null))] : []
    const deletedByAdmins = deletedByIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: deletedByIds } }, select: { id: true, prenom: true, nom: true } })
      : []
    const adminNameById = new Map(deletedByAdmins.map(a => [a.id, `${a.prenom} ${a.nom}`]))

    const shaped = orders.map(o => {
      const merchantStoreIds = [...new Set(o.items.map(i => i.product.storeId).filter((id): id is number => id != null))]
      return {
        ...o,
        items: o.items.map(({ product: _product, ...item }) => item),
        merchants: merchantStoreIds.map(id => ({ id, name: storeNameById.get(id) ?? 'Boutique' })),
        deletedByName: o.deletedBy ? (adminNameById.get(o.deletedBy) ?? 'Admin') : null,
      }
    })

    res.json({ success: true, data: { orders: shaped, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

const bulkDeleteSchema = z.object({ ids: z.array(z.string().cuid()).min(1).max(200) })

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/admin/bulk-delete  [ADMIN]
   Suppression douce (sélection multiple, validée côté client par une
   confirmation) — les lignes restent en base pour l'historique/comptabilité,
   juste exclues des listings admin. Voir GET /admin/all?deleted=true pour
   la corbeille et POST /admin/:id/restore pour annuler.
───────────────────────────────────────────────────────────── */
router.post('/admin/bulk-delete', requireAdmin, validate(bulkDeleteSchema), async (req, res) => {
  try {
    const { ids } = req.body as z.infer<typeof bulkDeleteSchema>

    const targets = await prisma.order.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, orderNumber: true },
    })
    if (targets.length === 0) {
      res.status(404).json({ success: false, message: 'Aucune commande à supprimer (déjà supprimées ou introuvables)' })
      return
    }

    await prisma.order.updateMany({
      where: { id: { in: targets.map(t => t.id) } },
      data: { deletedAt: new Date(), deletedBy: req.user!.userId },
    })

    for (const t of targets) {
      logAdminAction(req, { action: 'order.delete', targetType: 'Order', targetId: t.id, metadata: { orderNumber: t.orderNumber, batchSize: targets.length } })
    }

    res.json({ success: true, message: `${targets.length} commande(s) supprimée(s)`, data: { deleted: targets.length } })
  } catch (err) {
    logger.error('[orders] échec suppression multiple', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/admin/:id/restore  [ADMIN]
───────────────────────────────────────────────────────────── */
router.post('/admin/:id/restore', requireAdmin, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const order = await prisma.order.findUnique({ where: { id: req.params['id']! } })
    if (!order || !order.deletedAt) {
      res.status(404).json({ success: false, message: 'Commande introuvable dans la corbeille' })
      return
    }

    await prisma.order.update({ where: { id: order.id }, data: { deletedAt: null, deletedBy: null } })
    logAdminAction(req, { action: 'order.restore', targetType: 'Order', targetId: order.id, metadata: { orderNumber: order.orderNumber } })

    res.json({ success: true, message: 'Commande restaurée' })
  } catch (err) {
    logger.error('[orders] échec restauration', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/admin/archive-all  [ADMIN]
   Variante de bulk-delete sans limite de 200 : archive TOUTES les
   commandes non encore archivées en un seul appel (remise à zéro du
   dashboard avant un vrai lancement — voir corbeille/restore pour annuler).
   Mêmes garanties : suppression douce uniquement (deletedAt), les lignes
   et tout l'historique financier côté merchantgo restent intacts, rien
   n'est jamais recalculé ou annulé rétroactivement pour les marchands.
───────────────────────────────────────────────────────────── */
router.post('/admin/archive-all', requireAdmin, async (req, res) => {
  try {
    const result = await prisma.order.updateMany({
      where: { deletedAt: null },
      data: { deletedAt: new Date(), deletedBy: req.user!.userId },
    })

    logAdminAction(req, { action: 'order.archive_all', targetType: 'Order', targetId: 'bulk', metadata: { count: result.count } })

    res.json({ success: true, message: `${result.count} commande(s) archivée(s)`, data: { archived: result.count } })
  } catch (err) {
    logger.error('[orders] échec archivage global', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   GET /api/orders/:id  — Détail commande
───────────────────────────────────────────────────────────── */
router.get('/:id', optionalAuth, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const paramId = req.params['id'] ?? ''

    const order = await prisma.order.findFirst({
      where: orderOwnershipWhere(req, paramId),
      include: { items: true },
    })

    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }

    res.json({ success: true, data: order })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   GET /api/orders/:id/invoice  — Facture PDF
   Même règle d'accès que GET /:id (propriétaire, commande invité, ou admin).
───────────────────────────────────────────────────────────── */
router.get('/:id/invoice', optionalAuth, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const paramId = req.params['id'] ?? ''

    const order = await prisma.order.findFirst({
      where: orderOwnershipWhere(req, paramId),
      include: { items: true },
    })

    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }

    const settings = await prisma.siteSettings.upsert({ where: { id: 1 }, create: {}, update: {} })

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="facture-${order.orderNumber}.pdf"`)

    const doc = buildInvoicePdf(order, settings)
    doc.pipe(res)
    doc.end()
  } catch (err) {
    logger.error('[INVOICE]', err)
    res.status(500).json({ success: false, message: 'Erreur lors de la génération de la facture' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/:id/verify-payment — Vérification en direct
   Appelée par la page de retour WiniPayer (voir koili PaymentVerificationPage) :
   returnUrl ET cancelUrl pointent tous les deux vers cette page neutre — on
   ne déduit JAMAIS le résultat depuis l'URL de redirection, seul un aller-
   retour vers merchantgo (qui revérifie lui-même auprès de WiniPayer) fait
   foi. Même règle d'accès que GET /:id.
───────────────────────────────────────────────────────────── */
router.post('/:id/verify-payment', optionalAuth, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const paramId = req.params['id'] ?? ''
    const order = await prisma.order.findFirst({ where: orderOwnershipWhere(req, paramId) })

    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }

    // Rien à vérifier : paiement à la livraison, jamais passé par la
    // passerelle, ou déjà dans un état terminal (payée ou annulée).
    const alreadyFinal = order.paymentStatus === 'paid' || order.status === 'cancelled'
    // geniusPayRef pour toute commande en ligne créée depuis la bascule ;
    // winipayerRef en repli pour une commande encore suivie par WiniPayer
    // (créée juste avant la bascule, paiement pas encore résolu) — jamais
    // les deux à la fois sur une même commande.
    const gatewayRef = order.geniusPayRef ?? order.winipayerRef
    if (order.paymentMethod === 'cash' || !gatewayRef || alreadyFinal) {
      res.json({ success: true, data: order })
      return
    }

    try {
      // merchantgo revérifie l'état réel auprès de la passerelle et, si le
      // paiement est dans un état terminal, rappelle lui-même
      // mark-paid/mark-cancelled sur ce même backend — par le temps que cet
      // appel revienne, notre propre commande est donc déjà à jour.
      if (order.geniusPayRef) await refreshGeniusPayPayment(order.geniusPayRef)
      else await refreshWinipayerPayment(order.winipayerRef!)
    } catch (err) {
      logger.error('[orders] échec vérification paiement', order.orderNumber, err)
      // Non bloquant : on renvoie l'état connu, le frontend pourra réessayer.
    }

    const refreshed = await prisma.order.findUnique({ where: { id: order.id } })
    res.json({ success: true, data: refreshed })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/:id/pay — (re)génère un lien de paiement
   Pour une commande en ligne créée mais jamais payée : soit le lien
   initial n'a jamais été ouvert (client reparti), soit sa création a
   échoué à la commande (merchantgo/GeniusPay indisponible — la commande
   reste créée quand même, voir orderPaymentUrl plus haut, dégradation
   délibérée). Sans cette route, une commande née dans ce dernier cas
   n'avait AUCUN moyen d'être payée a posteriori : paymentUrl n'est généré
   qu'une fois à la création, et verify-payment ne vérifie qu'un paiement
   déjà tenté (gatewayRef posé), il n'en crée jamais un nouveau.
   Idempotent côté merchantgo (CreatePayment) : un appel répété pour la
   même commande encore en attente renvoie le MÊME lien, jamais une
   nouvelle transaction.
───────────────────────────────────────────────────────────── */
router.post('/:id/pay', optionalAuth, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const paramId = req.params['id'] ?? ''
    const order = await prisma.order.findFirst({ where: orderOwnershipWhere(req, paramId) })
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }
    if (order.paymentMethod === 'cash') {
      res.status(400).json({ success: false, message: 'Cette commande est en paiement à la livraison' })
      return
    }
    if (order.paymentStatus === 'paid') {
      res.status(400).json({ success: false, message: 'Cette commande est déjà payée' })
      return
    }
    if (order.status === 'cancelled') {
      res.status(400).json({ success: false, message: 'Cette commande a été annulée' })
      return
    }

    const paymentUrl = await orderPaymentUrl(order)
    if (!paymentUrl) {
      res.status(502).json({ success: false, message: 'Le paiement en ligne est momentanément indisponible — réessayez dans quelques instants' })
      return
    }

    res.json({ success: true, data: { paymentUrl } })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   PUT /api/orders/:id/cancel  — Annuler une commande
───────────────────────────────────────────────────────────── */
router.put('/:id/cancel', requireAuth, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const order = await prisma.order.findFirst({
      where: { OR: [{ id: req.params['id'] }, { orderNumber: req.params['id'] }], userId: req.user!.userId },
    })

    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }

    if (!['pending', 'confirmed'].includes(order.status)) {
      res.status(400).json({ success: false, message: 'Cette commande ne peut plus être annulée' })
      return
    }

    await applyOrderStatusChange(order.id, 'cancelled')

    res.json({ success: true, message: 'Commande annulée' })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   PUT /api/orders/:id/status  [ADMIN]
───────────────────────────────────────────────────────────── */
router.put('/:id/status', requireAdmin, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const schema = z.object({ status: z.enum(ORDER_STATUSES) })
    const { status } = schema.parse(req.body)

    const order = await applyOrderStatusChange(req.params['id']!, status)
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }

    logAdminAction(req, { action: 'order.status.update', targetType: 'Order', targetId: req.params['id']!, metadata: { newStatus: status } })
    res.json({ success: true, message: 'Statut mis à jour' })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/:id/review-request  [ADMIN]
   (Re)envoie au client le lien "Laisser un avis" d'une commande livrée —
   pour les commandes livrées avant l'envoi automatique, ou un lien perdu.
───────────────────────────────────────────────────────────── */
router.post('/:id/review-request', requireAdmin, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const order = await prisma.order.findUnique({ where: { id: req.params['id']! }, select: { status: true } })
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }
    if (order.status !== 'delivered') {
      res.status(400).json({ success: false, message: 'Le lien d\'avis ne peut être envoyé que pour une commande livrée.' })
      return
    }
    const sent = await requestOrderReview(req.params['id']!, true)
    if (!sent) {
      res.status(500).json({ success: false, message: 'Échec de l\'envoi du lien d\'avis' })
      return
    }
    logAdminAction(req, { action: 'order.review_request', targetType: 'Order', targetId: req.params['id']! })
    res.json({ success: true, message: 'Lien d\'avis envoyé au client' })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ── PATCH /api/orders/:id/status  [ADMIN] — alias PATCH ─── */
router.patch('/:id/status', requireAdmin, validateParams(zCuidIdParam), async (req, res) => {
  try {
    const schema = z.object({ status: z.enum(ORDER_STATUSES) })
    const { status } = schema.parse(req.body)

    const order = await applyOrderStatusChange(req.params['id']!, status)
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }
    logAdminAction(req, { action: 'order.status.update', targetType: 'Order', targetId: req.params['id']!, metadata: { newStatus: status } })
    res.json({ success: true, data: { order } })
  } catch {
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

/* ─────────────────────────────────────────────────────────────
   POST /api/orders/:id/refund  [ADMIN]
   POST /api/orders/:id/confirm-refund  [ADMIN]

   Remboursement DIRECT d'une commande entière — distinct du flux
   OrderReturn (retour produit avec réception/preuve, voir routes/returns.ts) :
   sert aux cas sans retour physique (erreur de prix, annulation après
   paiement...). Cycle de vie porté par Order.paymentStatus
   ("paid" → "refund_pending" → "refunded"), JAMAIS par Order.status (qui
   reste la progression de livraison, orthogonale).

   GeniusPay n'expose aucune API pour déclencher un remboursement (voir
   merchantgo/internal/geniuspay/client.go) : /refund n'initie que notre
   côté (stock restitué, statut "en attente"), le virement réel se fait
   hors API (ticket support GeniusPay, ou Payout manuel Mobile Money). La
   confirmation finale arrive soit du webhook GeniusPay "payment.refunded"
   (routes/internal.ts, mark-refunded), soit de /confirm-refund ci-dessous.
───────────────────────────────────────────────────────────── */
const refundOrderSchema = z.object({
  amount: z.number().int().positive(),
  reason: z.string().min(3).max(500),
  method: z.enum(['geniuspay_support', 'manual_payout']),
})

router.post('/:id/refund', requireAdmin, validateParams(zCuidIdParam), validate(refundOrderSchema), async (req, res) => {
  try {
    const id = req.params['id']!
    const { amount, reason, method } = req.body as z.infer<typeof refundOrderSchema>

    const order = await prisma.order.findUnique({ where: { id }, include: { items: true } })
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }
    if (order.paymentStatus !== 'paid') {
      res.status(409).json({ success: false, message: `Seule une commande payée peut être remboursée (statut actuel : "${order.paymentStatus}")` })
      return
    }
    if (amount > order.total) {
      res.status(400).json({ success: false, message: `Le montant ne peut pas dépasser ${order.total} FCFA (total payé)` })
      return
    }

    // Stock restitué MAINTENANT (décision admin), pas à la confirmation
    // finale — même doctrine que applyOrderStatusChange pour cancelled/
    // refunded : l'inventaire repart en vente dès que la décision est prise,
    // pas bloqué en attendant un virement qui peut prendre plusieurs jours.
    await prisma.$transaction(async tx => {
      for (const item of order.items) {
        await tx.product.update({
          where: { id: item.productId },
          data:  { stock: { increment: item.qty }, sold: { decrement: item.qty } },
        })
      }
      await tx.order.update({
        where: { id },
        data: { paymentStatus: 'refund_pending', refundAmount: amount, refundReason: reason, refundMethod: method },
      })
    })

    logger.info('[orders] remboursement direct initié', id, order.orderNumber, req.user?.userId, amount, reason, method)
    logAdminAction(req, { action: 'order.refund.initiate', targetType: 'Order', targetId: id, metadata: { amount, reason, method } })

    // Débit du solde marchand MAINTENANT aussi — symétrique au crédit
    // reçu lors du paiement, jamais attendre la confirmation finale pour
    // ne pas laisser un marchand garder temporairement de l'argent déjà
    // promis au client.
    notifyMerchantsOrderDirectRefund(id, amount, order.total).catch(err => logger.error('[orders] échec débit remboursement marchand', id, err))

    sendOrderStatusEmail(order.clientEmail, order.clientPrenom, order.orderNumber, 'refund_pending').catch(() => {})

    res.json({ success: true, message: 'Remboursement initié — stock restitué, en attente de confirmation' })
  } catch (err) {
    logger.error('[orders] échec initiation remboursement', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

const confirmRefundSchema = z.object({
  refundReference: z.string().min(1).max(150),
})

/**
 * Confirmation manuelle — "Marquer comme remboursé" côté admin, pour les
 * cas où le virement est fait hors de tout webhook (method=manual_payout,
 * ex: Payout Mobile Money direct) ou en secours si le webhook GeniusPay
 * n'arrive jamais pour un ticket support résolu de leur côté.
 */
router.post('/:id/confirm-refund', requireAdmin, validateParams(zCuidIdParam), validate(confirmRefundSchema), async (req, res) => {
  try {
    const id = req.params['id']!
    const { refundReference } = req.body as z.infer<typeof confirmRefundSchema>

    const order = await prisma.order.findUnique({ where: { id } })
    if (!order) {
      res.status(404).json({ success: false, message: 'Commande introuvable' })
      return
    }
    if (order.paymentStatus === 'refunded') {
      res.json({ success: true, message: 'Déjà confirmé' })
      return
    }
    if (order.paymentStatus !== 'refund_pending') {
      res.status(409).json({ success: false, message: `Aucun remboursement en attente pour cette commande (statut : "${order.paymentStatus}")` })
      return
    }

    const updated = await prisma.order.update({
      where: { id },
      data: { paymentStatus: 'refunded', refundedAt: new Date(), refundReference },
    })

    logger.info('[orders] remboursement confirmé manuellement', id, order.orderNumber, req.user?.userId, refundReference)
    logAdminAction(req, { action: 'order.refund.confirm', targetType: 'Order', targetId: id, metadata: { refundReference, source: 'manual' } })

    sendOrderStatusEmail(updated.clientEmail, updated.clientPrenom, updated.orderNumber, 'refunded').catch(() => {})

    res.json({ success: true, message: 'Remboursement confirmé' })
  } catch (err) {
    logger.error('[orders] échec confirmation remboursement', err)
    res.status(500).json({ success: false, message: 'Erreur serveur' })
  }
})

export default router
