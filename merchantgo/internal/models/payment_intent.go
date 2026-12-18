package models

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type PaymentProvider string

const (
	// ProviderWinipayer n'est plus produit par de nouveaux paiements (voir
	// payment_service.CreatePayment) — conservé pour les PaymentIntent déjà
	// en base (historique, et toute transaction encore en attente au moment
	// de la bascule vers GeniusPay).
	ProviderWinipayer PaymentProvider = "winipayer"
	ProviderGeniusPay PaymentProvider = "geniuspay"
)

type PaymentState string

const (
	// PaymentProcessing — l'intention a été créée par CreatePayment mais le
	// worker n'a pas encore obtenu de checkout_url auprès de GeniusPay.
	// Création asynchrone : le navigateur reçoit immédiatement l'intent et
	// pollera jusqu'à l'obtention du checkout_url (ou d'un échec définitif).
	PaymentProcessing PaymentState = "processing"
	PaymentPending    PaymentState = "pending"
	PaymentSuccess    PaymentState = "success"
	PaymentFailed     PaymentState = "failed"
	PaymentCancelled  PaymentState = "cancelled"
	// PaymentRefunded — jamais atteint via le statut d'un CheckStatus
	// classique (GeniusPay ne documente aucune valeur de statut dédiée après
	// remboursement) : posé uniquement depuis l'événement webhook
	// "payment.refunded", voir payment_service.ConfirmRefund.
	PaymentRefunded PaymentState = "refunded"
)

// EstTerminal indique si l'état est définitif (aucune transition ultérieure
// possible depuis le worker ou le webhook). Sert à protéger contre
// l'écrasement d'un paiement confirmé par une réponse GeniusPay tardive.
func (s PaymentState) IsTerminal() bool {
	return s == PaymentSuccess || s == PaymentFailed ||
		s == PaymentCancelled || s == PaymentRefunded
}

// PaymentIntent trace chaque paiement en ligne initié pour une commande
// koli — la source de vérité du STATUT de paiement d'une commande reste
// backend/ (Order.paymentStatus), cette table sert à merchantgo pour
// retrouver quelle commande correspond à quelle transaction passerelle
// (ProviderRef) et éviter de rappeler backend deux fois pour la même
// confirmation (voir payment_service.go, ConfirmPayment).
type PaymentIntent struct {
	ID       uuid.UUID       `gorm:"type:uuid;primaryKey" json:"id"`
	Provider PaymentProvider `gorm:"type:varchar(20);not null" json:"provider"`
	// ProviderRef — référence renvoyée par la passerelle. Pendant la phase
	// processing (création asynchrone), on stocke temporairement l'ID de
	// l'intent lui-même pour satisfaire la contrainte uniqueIndex (deux
	// intents en processing ne doivent pas partager la même valeur vide).
	// Le worker remplace cette valeur par la vraie référence GeniusPay dès
	// qu'il l'obtient. Pour les paiements WiniPayer historiques, c'est
	// toujours la référence WiniPayer.
	ProviderRef string `gorm:"type:varchar(150);not null;uniqueIndex" json:"provider_ref"`

	// Une commande koli peut, en théorie, avoir plusieurs tentatives de
	// paiement (lien expiré, client relance) — pas d'unicité stricte sur
	// OrderID seul, seulement sur (OrderID, State=pending) via requête
	// applicative plutôt qu'une contrainte DB, pour rester simple.
	OrderID     string `gorm:"type:varchar(100);not null;index" json:"order_id"`
	OrderNumber string `gorm:"type:varchar(50);not null" json:"order_number"`

	Amount   int    `gorm:"not null" json:"amount"` // FCFA, unité entière
	Currency string `gorm:"type:varchar(10);not null;default:xof" json:"currency"`

	// ReturnURL/CancelURL — URLs de retour GeniusPay, persistées sur l'intent
	// car la création du paiement est asynchrone : le worker ne les a plus
	// sous la main au moment de l'appel GeniusPay.
	ReturnURL string `gorm:"type:text" json:"-"`
	CancelURL string `gorm:"type:text" json:"-"`

	State       PaymentState `gorm:"type:varchar(20);not null;default:pending" json:"state"`
	OperatorRef string       `gorm:"type:varchar(150)" json:"operator_ref,omitempty"` // renvoyé par WiniPayer une fois payé
	CheckoutURL string       `gorm:"type:text" json:"-"`

	// --- Champs de suivi du traitement asynchrone (worker GeniusPay) ---
	// Pendante uniquement pour les intents en state=processing. Le worker
	// remplit ProviderRef + CheckoutURL et passe l'état à pending, ou à
	// failed après PaymentWorkerMaxAttempts tentatives.

	// ProcessingAttempts — nombre de tentatives d'appel GeniusPay déjà
	// effectuées pour obtenir le checkout_url. Sert au backoff exponentiel
	// et à la limite de réessais.
	ProcessingAttempts int `gorm:"not null;default:0" json:"processing_attempts,omitempty"`
	// ProcessingError — dernier message d'erreur de l'appel GeniusPay
	// (très verbeux parfois, on tronque côté worker avant stockage).
	// Exposé au client via l'endpoint de polling quand state=failed.
	ProcessingError string `gorm:"type:text" json:"error_message,omitempty"`
	// LockedAt — moment où un worker a réservé cet intent pour traitement.
	// NULL = libre. Un verrou plus vieux que PaymentWorkerLockDuration est
	// considéré comme abandonné (crash du worker) et repris par un autre.
	LockedAt *time.Time `json:"-"`
	// LockedBy — identifiant du worker ayant posé le verrou (UUID généré
	// au démarrage du process). Utile pour le diagnostique multi-instance.
	LockedBy string `gorm:"type:varchar(64)" json:"-"`
	// NextRetryAt — avant cette date, le worker ne doit pas retenter
	// l'appel GeniusPay (backoff exponentiel). NULL = immédiatement
	// éligible (première tentative ou après une réussite).
	NextRetryAt *time.Time `json:"-"`
	// ProcessedAt — date à laquelle le worker a obtenu le checkout_url
	// (state=processing→pending) ou a marqué l'échec définitif
	// (state=processing→failed). NULL tant que le traitement n'est pas
	// terminé.
	ProcessedAt *time.Time `json:"processed_at,omitempty"`

	ConfirmedAt *time.Time `json:"confirmed_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

func (p *PaymentIntent) BeforeCreate(tx *gorm.DB) error {
	if p.ID == uuid.Nil {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		p.ID = id
	}
	return nil
}

func (PaymentIntent) TableName() string { return "payment_intents" }
