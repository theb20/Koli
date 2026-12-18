package services

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"

	"merchantgo/internal/geniuspay"
	"merchantgo/internal/models"
	"merchantgo/internal/repository"
)

type workerFakeRepo struct {
	claimed       *models.PaymentIntent
	completeCalls int
	failCalls     int
	failed        bool
	completeErr   error
}

func (r *workerFakeRepo) Create(context.Context, *models.PaymentIntent) error { return nil }
func (r *workerFakeRepo) CreateIfNoActive(_ context.Context, p *models.PaymentIntent) (*models.PaymentIntent, error) {
	return p, nil
}
func (r *workerFakeRepo) FindByProviderRef(context.Context, string) (*models.PaymentIntent, error) {
	return nil, nil
}
func (r *workerFakeRepo) FindByID(context.Context, uuid.UUID) (*models.PaymentIntent, error) {
	return nil, nil
}
func (r *workerFakeRepo) FindActiveByOrderID(context.Context, string) (*models.PaymentIntent, error) {
	return nil, nil
}
func (r *workerFakeRepo) FindPendingByOrderID(context.Context, string) (*models.PaymentIntent, error) {
	return nil, nil
}
func (r *workerFakeRepo) ClaimNextForProcessing(context.Context, string, time.Time) (*models.PaymentIntent, error) {
	p := r.claimed
	r.claimed = nil
	return p, nil
}
func (r *workerFakeRepo) CompleteProcessing(context.Context, uuid.UUID, string, string) error {
	r.completeCalls++
	if r.completeErr != nil {
		return r.completeErr
	}
	return nil
}
func (r *workerFakeRepo) FailProcessing(_ context.Context, _ uuid.UUID, _ string, _ time.Time, maxAttempts int) error {
	r.failCalls++
	if r.claimedAttempt(maxAttempts) {
		r.failed = true
	}
	return nil
}
func (r *workerFakeRepo) Update(context.Context, *models.PaymentIntent) error { return nil }

func (r *workerFakeRepo) claimedAttempt(maxAttempts int) bool {
	return r.failCalls >= maxAttempts
}

type workerFakeCreator struct {
	result *geniuspay.CreatePaymentResult
	err    error
}

func (c *workerFakeCreator) NewGeniusPayClient() (GeniusPayPaymentCreator, error) {
	return c, nil
}

func (c *workerFakeCreator) CreatePayment(context.Context, geniuspay.CreatePaymentInput) (*geniuspay.CreatePaymentResult, error) {
	return c.result, c.err
}

func TestPaymentWorkerCompletesProcessingIntent(t *testing.T) {
	repo := &workerFakeRepo{claimed: &models.PaymentIntent{
		ID: uuid.New(), OrderID: "order-1", OrderNumber: "KLI-1",
		Amount: 5000, State: models.PaymentProcessing, ProcessingAttempts: 1,
	}}
	creator := &workerFakeCreator{result: &geniuspay.CreatePaymentResult{
		Reference: "gp-ref-1", CheckoutURL: "https://pay.example/1",
	}}
	worker := NewPaymentWorker(repo, creator, zap.NewNop(), time.Second, 3, time.Minute, time.Second)

	processed, err := worker.processOne(context.Background())
	if err != nil || !processed {
		t.Fatalf("traitement attendu: processed=%v err=%v", processed, err)
	}
	if repo.completeCalls != 1 || repo.failCalls != 0 {
		t.Fatalf("résultat inattendu: complete=%d fail=%d", repo.completeCalls, repo.failCalls)
	}
}

func TestPaymentWorkerRecordsDefinitiveFailure(t *testing.T) {
	repo := &workerFakeRepo{claimed: &models.PaymentIntent{
		ID: uuid.New(), OrderID: "order-2", OrderNumber: "KLI-2",
		Amount: 5000, State: models.PaymentProcessing, ProcessingAttempts: 3,
	}}
	creator := &workerFakeCreator{err: errors.New("timeout ambiguous")}
	worker := NewPaymentWorker(repo, creator, zap.NewNop(), time.Second, 3, time.Minute, time.Second)

	processed, err := worker.processOne(context.Background())
	if err != nil || !processed {
		t.Fatalf("traitement attendu: processed=%v err=%v", processed, err)
	}
	if repo.failCalls != 1 {
		t.Fatalf("attendu 1 échec enregistré, got %d", repo.failCalls)
	}
}

func TestPaymentWorkerDoesNotRetryAmbiguousTimeout(t *testing.T) {
	repo := &workerFakeRepo{claimed: &models.PaymentIntent{
		ID: uuid.New(), OrderID: "order-ambiguous", OrderNumber: "KLI-AMB",
		Amount: 5000, State: models.PaymentProcessing, ProcessingAttempts: 1,
	}}
	creator := &workerFakeCreator{err: context.DeadlineExceeded}
	worker := NewPaymentWorker(repo, creator, zap.NewNop(), time.Second, 8, time.Minute, time.Second)

	processed, err := worker.processOne(context.Background())
	if err != nil || !processed {
		t.Fatalf("traitement attendu: processed=%v err=%v", processed, err)
	}
	if repo.failCalls != 1 {
		t.Fatalf("timeout ambigu attendu une seule fois, got %d", repo.failCalls)
	}
}

func TestPaymentWorkerAbandonedLockIsReclaimed(t *testing.T) {
	repo := &workerFakeRepo{claimed: &models.PaymentIntent{
		ID: uuid.New(), OrderID: "order-3", State: models.PaymentProcessing, ProcessingAttempts: 1,
	}, completeErr: repository.ErrRecordConflict}
	creator := &workerFakeCreator{result: &geniuspay.CreatePaymentResult{
		Reference: "gp-ref-3", CheckoutURL: "https://pay.example/3",
	}}
	worker := NewPaymentWorker(repo, creator, zap.NewNop(), time.Second, 3, time.Minute, time.Second)

	processed, err := worker.processOne(context.Background())
	if err != nil || !processed {
		t.Fatalf("job abandonné/repris attendu: processed=%v err=%v", processed, err)
	}
}
