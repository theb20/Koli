package repository

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"merchantgo/internal/models"
)

type PaymentRepository interface {
	Create(ctx context.Context, p *models.PaymentIntent) error
	// CreateIfNoActive protège la création atomiquement, y compris entre
	// plusieurs instances. Elle réutilise une intention active compatible
	// ou crée la nouvelle intention dans la même transaction PostgreSQL.
	CreateIfNoActive(ctx context.Context, p *models.PaymentIntent) (*models.PaymentIntent, error)
	FindByProviderRef(ctx context.Context, providerRef string) (*models.PaymentIntent, error)
	FindByID(ctx context.Context, id uuid.UUID) (*models.PaymentIntent, error)
	// FindActiveByOrderID renvoie la dernière intention encore active
	// (processing OU pending) d'une commande (nil si aucune). Sert
	// l'idempotence de CreatePayment en mode asynchrone : un intent en
	// processing (sans checkout_url encore) doit aussi être réutilisé.
	FindActiveByOrderID(ctx context.Context, orderID string) (*models.PaymentIntent, error)
	// FindPendingByOrderID est conservé pour les tests existants —
	// équivalent à FindActiveByOrderID mais ne renvoie que pending.
	FindPendingByOrderID(ctx context.Context, orderID string) (*models.PaymentIntent, error)
	// ClaimNextForProcessing réserve atomiquement le prochain intent
	// éligible au traitement par le worker : state=processing, non verrouillé
	// (ou verrou expiré), et dont next_retry_at est passé. La réservation
	// pose locked_at=now(), locked_by=workerID, processing_attempts++.
	// Renvoie (nil, nil) si aucun travail n'est disponible.
	ClaimNextForProcessing(ctx context.Context, workerID string, lockExpiry time.Time) (*models.PaymentIntent, error)
	// CompleteProcessing marque un intent comme traité avec succès :
	// state=pending, provider_ref + checkout_url renseignés, processed_at,
	// et libère le verrou. Renvoie ErrRecordConflict si l'état n'est plus
	// processing (écrasement d'un terminal interdit).
	CompleteProcessing(ctx context.Context, id uuid.UUID, providerRef, checkoutURL string) error
	// FailProcessing marque un intent comme échoué provisoirement ou
	// définitivement : incrémente processing_attempts, stocke errorMessage,
	// pose next_retry_at = now + backoff. Si attempts >= maxAttempts,
	// state passe à failed (définitif) et processed_at est posé. Dans tous
	// les cas, le verrou est libéré.
	FailProcessing(ctx context.Context, id uuid.UUID, errorMessage string, nextRetryAt time.Time, maxAttempts int) error
	Update(ctx context.Context, p *models.PaymentIntent) error
}

// ErrRecordConflict — l'enregistrement a été modifié entre-temps (état
// passé en terminal par un webhook, par exemple). Le worker doit abandonner
// ce job plutôt que d'écraser un terminal.
var ErrRecordConflict = errors.New("payment_intent: record conflict (état terminal ou modifié)")

type gormPaymentRepository struct {
	db *gorm.DB
}

func NewPaymentRepository(db *gorm.DB) PaymentRepository {
	return &gormPaymentRepository{db: db}
}

func (r *gormPaymentRepository) Create(ctx context.Context, p *models.PaymentIntent) error {
	return r.db.WithContext(ctx).Create(p).Error
}

func (r *gormPaymentRepository) CreateIfNoActive(ctx context.Context, p *models.PaymentIntent) (*models.PaymentIntent, error) {
	var result *models.PaymentIntent
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtext($1))", p.OrderID).Error; err != nil {
			return err
		}

		var existing models.PaymentIntent
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("order_id = ? AND state IN ?", p.OrderID, []string{
				string(models.PaymentProcessing),
				string(models.PaymentPending),
			}).
			Order("created_at DESC").
			First(&existing).Error
		if err == nil {
			if existing.Amount == p.Amount {
				result = &existing
				return nil
			}
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		if err := tx.Create(p).Error; err != nil {
			return err
		}
		result = p
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (r *gormPaymentRepository) FindByProviderRef(ctx context.Context, providerRef string) (*models.PaymentIntent, error) {
	var p models.PaymentIntent
	err := r.db.WithContext(ctx).First(&p, "provider_ref = ?", providerRef).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (r *gormPaymentRepository) FindByID(ctx context.Context, id uuid.UUID) (*models.PaymentIntent, error) {
	var p models.PaymentIntent
	err := r.db.WithContext(ctx).First(&p, "id = ?", id).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (r *gormPaymentRepository) FindActiveByOrderID(ctx context.Context, orderID string) (*models.PaymentIntent, error) {
	var p models.PaymentIntent
	err := r.db.WithContext(ctx).
		Where("order_id = ? AND state IN ?", orderID, []string{string(models.PaymentProcessing), string(models.PaymentPending)}).
		Order("created_at DESC").
		First(&p).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (r *gormPaymentRepository) FindPendingByOrderID(ctx context.Context, orderID string) (*models.PaymentIntent, error) {
	var p models.PaymentIntent
	err := r.db.WithContext(ctx).Where("order_id = ? AND state = ?", orderID, models.PaymentPending).Order("created_at DESC").First(&p).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

// ClaimNextForProcessing utilise SELECT ... FOR UPDATE SKIP LOCKED pour
// réserver atomiquement un job parmi plusieurs workers concurrents. Un intent
// est éligible si :
//   - state = 'processing'
//   - locked_at IS NULL OU locked_at < lockExpiry (verrou abandonné)
//   - next_retry_at IS NULL OU next_retry_at <= now()
func (r *gormPaymentRepository) ClaimNextForProcessing(ctx context.Context, workerID string, lockExpiry time.Time) (*models.PaymentIntent, error) {
	var p models.PaymentIntent
	now := time.Now()

	// On ne peut pas mélanger FOR UPDATE SKIP LOCKED avec un UPDATE direct
	// dans GORM facilement. On fait donc : SELECT ... FOR UPDATE SKIP LOCKED
	// puis UPDATE dans la même transaction.
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("state = ? AND (locked_at IS NULL OR locked_at < ?) AND (next_retry_at IS NULL OR next_retry_at <= ?)",
				models.PaymentProcessing, lockExpiry, now).
			Order("created_at ASC").
			First(&p).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil // pas de travail disponible
			}
			return err
		}
		// Réservation atomique : pose le verrou et incrémente les tentatives.
		res := tx.Model(&models.PaymentIntent{}).
			Where("id = ? AND state = ?", p.ID, models.PaymentProcessing).
			Updates(map[string]any{
				"locked_at":           now,
				"locked_by":           workerID,
				"processing_attempts": gorm.Expr("processing_attempts + 1"),
			})
		if res.Error != nil {
			return res.Error
		}
		// On recharge pour renvoyer les valeurs à jour.
		return tx.First(&p, "id = ?", p.ID).Error
	})
	if err != nil {
		return nil, err
	}
	if p.ID == uuid.Nil {
		return nil, nil
	}
	return &p, nil
}

// CompleteProcessing marque le succès. La clause state = 'processing'
// garantit qu'on n'écrase jamais un intent passé en terminal par un webhook
// reçu entre-temps (ConfirmPayment a pu le marquer success/failed/cancelled).
func (r *gormPaymentRepository) CompleteProcessing(ctx context.Context, id uuid.UUID, providerRef, checkoutURL string) error {
	res := r.db.WithContext(ctx).Model(&models.PaymentIntent{}).
		Where("id = ? AND state = ?", id, models.PaymentProcessing).
		Updates(map[string]any{
			"state":         models.PaymentPending,
			"provider_ref":  providerRef,
			"checkout_url":  checkoutURL,
			"processed_at":  time.Now(),
			"locked_at":     nil,
			"locked_by":     "",
			"next_retry_at": nil,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrRecordConflict
	}
	return nil
}

// FailProcessing stocke l'erreur et planifie la prochaine tentative, ou
// marque l'échec définitif si maxAttempts est atteint.
func (r *gormPaymentRepository) FailProcessing(ctx context.Context, id uuid.UUID, errorMessage string, nextRetryAt time.Time, maxAttempts int) error {
	now := time.Now()
	updates := map[string]any{
		"processing_error": errorMessage,
		"locked_at":        nil,
		"locked_by":        "",
	}
	// Si on a atteint ou dépassé maxAttempts, on marque failed définitif.
	// Sinon, on reste processing et on pose next_retry_at.
	// processing_attempts a déjà été incrémenté lors du Claim.
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p models.PaymentIntent
		if err := tx.First(&p, "id = ?", id).Error; err != nil {
			return err
		}
		if p.State != models.PaymentProcessing {
			return ErrRecordConflict
		}
		if p.ProcessingAttempts >= maxAttempts {
			updates["state"] = models.PaymentFailed
			updates["processed_at"] = now
			updates["next_retry_at"] = nil
		} else {
			updates["next_retry_at"] = nextRetryAt
		}
		res := tx.Model(&models.PaymentIntent{}).
			Where("id = ?", id).
			Updates(updates)
		return res.Error
	})
	return err
}

func (r *gormPaymentRepository) Update(ctx context.Context, p *models.PaymentIntent) error {
	return r.db.WithContext(ctx).Save(p).Error
}
