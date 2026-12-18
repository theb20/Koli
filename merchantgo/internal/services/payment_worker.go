package services

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"

	"merchantgo/internal/geniuspay"
	"merchantgo/internal/models"
	"merchantgo/internal/repository"
)

// GeniusPayClientCreator est l'abstraction utilisée par le worker pour
// obtenir un client GeniusPay configuré. Indirection nécessaire pour
// pouvoir injecter un fake dans les tests unitaires sans toucher à
// paymentService.geniusPayClient() (privé).
type GeniusPayClientCreator interface {
	NewGeniusPayClient() (GeniusPayPaymentCreator, error)
}

type GeniusPayPaymentCreator interface {
	CreatePayment(context.Context, geniuspay.CreatePaymentInput) (*geniuspay.CreatePaymentResult, error)
}

// PaymentWorker traite en background les PaymentIntent en state=processing :
// il réserve un job atomiquement (SELECT FOR UPDATE SKIP LOCKED), appelle
// GeniusPay pour obtenir le checkout_url, et met à jour l'intent. Si
// GeniusPay échoue, il applique un backoff exponentiel et retente jusqu'à
// PaymentWorkerMaxAttempts, après quoi l'intent passe en failed.
//
// Le worker est conçu pour tourner en multi-instance : chaque instance a un
// workerID unique, et la réservation atomique garantit qu'un même intent
// n'est traité que par un seul worker à la fois. Un verrou abandonné
// (crash du process) est repris après PaymentWorkerLockDuration secondes.
type PaymentWorker struct {
	repo     repository.PaymentRepository
	creator  GeniusPayClientCreator
	logger   *zap.Logger
	workerID string
	// interval entre deux scans de jobs.
	interval time.Duration
	// maxAttempts avant de passer l'intent en failed définitif.
	maxAttempts int
	// lockDuration : un verrou plus vieux que ça est considéré abandonné.
	lockDuration time.Duration
	// baseBackoff pour le backoff exponentiel : baseBackoff * 2^(attempts-1).
	baseBackoff time.Duration
}

// NewPaymentWorker construit un worker. creator est typiquement le
// paymentService (qui implémente geniusPayClient).
func NewPaymentWorker(
	repo repository.PaymentRepository,
	creator GeniusPayClientCreator,
	logger *zap.Logger,
	interval time.Duration,
	maxAttempts int,
	lockDuration time.Duration,
	baseBackoff time.Duration,
) *PaymentWorker {
	return &PaymentWorker{
		repo:         repo,
		creator:      creator,
		logger:       logger,
		workerID:     uuid.NewString(),
		interval:     interval,
		maxAttempts:  maxAttempts,
		lockDuration: lockDuration,
		baseBackoff:  baseBackoff,
	}
}

// Run démarre la boucle du worker. Elle s'arrête proprement quand ctx est
// annulé (appel depuis main.go à la réception de SIGINT/SIGTERM). Les jobs
// en cours ne sont pas interrompus brutalement : la boucle termine le job
// courant puis sort.
func (w *PaymentWorker) Run(ctx context.Context) {
	w.logger.Info("payment worker démarré", zap.String("workerID", w.workerID))
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			w.logger.Info("payment worker arrêté", zap.String("workerID", w.workerID))
			return
		case <-ticker.C:
			w.processBatch(ctx)
		}
	}
}

// processBatch traite un seul job par tick pour ne pas monopoliser la
// connexion DB. Si un job est traité, on reboucle immédiatement (sans
// attendre l'intervalle) pour vider la file plus vite.
func (w *PaymentWorker) processBatch(ctx context.Context) {
	for {
		processed, err := w.processOne(ctx)
		if err != nil {
			w.logger.Error("échec traitement job paiement", zap.Error(err))
		}
		if !processed {
			return // plus de travail disponible, on attend le prochain tick
		}
		// On continue immédiatement avec le prochain job éligible.
	}
}

// processOne réserve et traite un seul job. Renvoie (true, nil) si un job a
// été traité (succès ou échec enregistré), (false, nil) si aucun job
// n'était disponible.
func (w *PaymentWorker) processOne(ctx context.Context) (bool, error) {
	lockExpiry := time.Now().Add(-w.lockDuration)
	intent, err := w.repo.ClaimNextForProcessing(ctx, w.workerID, lockExpiry)
	if err != nil {
		return false, fmt.Errorf("claim job: %w", err)
	}
	if intent == nil {
		return false, nil
	}

	w.logger.Info("traitement création paiement GeniusPay",
		zap.String("intentID", intent.ID.String()),
		zap.String("orderID", intent.OrderID),
		zap.Int("attempt", intent.ProcessingAttempts))

	if err := w.handleIntent(ctx, intent); err != nil {
		// handleIntent a déjà enregistré l'échec en base (FailProcessing)
		// sauf si l'erreur vient de l'enregistrement lui-même.
		w.logger.Error("échec traitement intent",
			zap.String("intentID", intent.ID.String()),
			zap.Error(err))
	}
	return true, nil
}

// handleIntent appelle GeniusPay pour l'intent réservé et enregistre le
// résultat. En cas d'erreur d'appel GeniusPay, on calcule le backoff et on
// enregistre l'échec (provisoire ou définitif selon maxAttempts).
func (w *PaymentWorker) handleIntent(ctx context.Context, intent *models.PaymentIntent) error {
	client, err := w.creator.NewGeniusPayClient()
	if err != nil {
		return w.recordFailure(ctx, intent, err)
	}

	result, err := client.CreatePayment(ctx, geniuspay.CreatePaymentInput{
		Amount:      intent.Amount,
		Description: fmt.Sprintf("Paiement commande %s", intent.OrderNumber),
		// GeniusPay n'a qu'un couple success/error (pas de 3e URL "cancel"
		// distincte) — les deux pointent de toute façon vers la même page
		// neutre de vérification côté koili (voir orderPaymentUrl, backend/).
		SuccessURL: intent.ReturnURL,
		ErrorURL:   intent.CancelURL,
		Metadata:   map[string]any{"order_id": intent.OrderID, "order_number": intent.OrderNumber},
	})
	if err != nil {
		return w.recordFailure(ctx, intent, err)
	}

	if result.Reference == "" || result.CheckoutURL == "" {
		return w.recordFailure(ctx, intent, fmt.Errorf("réponse GeniusPay incomplète: ref=%q checkout=%q", result.Reference, result.CheckoutURL))
	}

	if err := w.repo.CompleteProcessing(ctx, intent.ID, result.Reference, result.CheckoutURL); err != nil {
		if err == repository.ErrRecordConflict {
			w.logger.Warn("intent passé en terminal pendant le traitement GeniusPay — abandon",
				zap.String("intentID", intent.ID.String()))
			return nil
		}
		return fmt.Errorf("enregistrement succès: %w", err)
	}

	w.logger.Info("paiement GeniusPay créé (checkout prêt)",
		zap.String("intentID", intent.ID.String()),
		zap.String("orderID", intent.OrderID),
		zap.String("providerRef", result.Reference))
	return nil
}

// recordFailure enregistre l'échec de l'appel GeniusPay : stocke le message
// d'erreur, calcule le next_retry_at (backoff exponentiel), et laisse
// FailProcessing décider si on reste en processing (nouvelle tentative) ou
// si on passe en failed (maxAttempts atteint).
func (w *PaymentWorker) recordFailure(ctx context.Context, intent *models.PaymentIntent, callErr error) error {
	msg := truncate(callErr.Error(), 500)
	// Un timeout peut intervenir après que GeniusPay a accepté la création
	// mais avant la réception de la réponse. Sans clé d'idempotence fournisseur
	// fiable, relancer le POST pourrait créer un second paiement. On arrête donc
	// immédiatement ce cas ambigu et expose l'erreur au polling.
	if isAmbiguousTimeout(callErr) {
		msg = "GeniusPay : timeout ambigü, résultat de création inconnu — aucune nouvelle création automatique"
		if err := w.repo.FailProcessing(ctx, intent.ID, msg, time.Now(), 1); err != nil {
			if err == repository.ErrRecordConflict {
				return nil
			}
			return fmt.Errorf("enregistrement timeout ambigu: %w", err)
		}
		w.logger.Error("timeout GeniusPay ambigu — création non relancée",
			zap.String("intentID", intent.ID.String()),
			zap.String("orderID", intent.OrderID),
			zap.Error(callErr))
		return nil
	}
	nextRetry := w.nextRetryAt(intent.ProcessingAttempts)
	if err := w.repo.FailProcessing(ctx, intent.ID, msg, nextRetry, w.maxAttempts); err != nil {
		if err == repository.ErrRecordConflict {
			w.logger.Warn("intent passé en terminal pendant l'enregistrement de l'échec — abandon",
				zap.String("intentID", intent.ID.String()))
			return nil
		}
		return fmt.Errorf("enregistrement échec: %w", err)
	}
	w.logger.Warn("échec appel GeniusPay — nouvelle tentative planifiée",
		zap.String("intentID", intent.ID.String()),
		zap.String("orderID", intent.OrderID),
		zap.Int("attempt", intent.ProcessingAttempts),
		zap.String("nextRetry", nextRetry.Format(time.RFC3339)),
		zap.String("error", msg))
	return nil
}

// nextRetryAt calcule le prochain moment de tentative selon un backoff
// exponentiel : baseBackoff * 2^(attempts-1). Plafonné à 1h pour éviter
// des délais déraisonnables.
func (w *PaymentWorker) nextRetryAt(attempts int) time.Time {
	backoff := w.baseBackoff
	for i := 1; i < attempts; i++ {
		backoff *= 2
	}
	if backoff > time.Hour {
		backoff = time.Hour
	}
	return time.Now().Add(backoff)
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}

func isAmbiguousTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "timeout") ||
		strings.Contains(message, "timed out") ||
		strings.Contains(message, "client.timeout")
}
