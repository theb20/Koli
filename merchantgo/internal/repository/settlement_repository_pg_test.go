package repository

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	"merchantgo/internal/models"
)

// AggregateByUser écrit son SELECT à la main : ses noms de colonnes doivent
// suivre la convention GORM, sinon la requête part en 42703 (« column does not
// exist ») et TOUT le règlement mensuel échoue — c'est exactement ce qui s'est
// produit en production avec geniuspay_fee_amount au lieu de
// genius_pay_fee_amount. Aucun fake ne peut attraper ça : il faut un vrai
// Postgres et le schéma tel qu'AutoMigrate le crée.
//
// Le test ne tourne que si TEST_DATABASE_URL pointe vers une base jetable :
//
//	createdb merchantgo_regress
//	TEST_DATABASE_URL="postgres://localhost/merchantgo_regress?sslmode=disable" go test ./internal/repository/
func TestAggregateByUserMatchesMigratedSchema(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL absent — test d'intégration Postgres ignoré")
	}

	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("connexion: %v", err)
	}
	if err := db.Migrator().DropTable(&models.WalletTransaction{}); err != nil {
		t.Fatalf("nettoyage: %v", err)
	}
	// Le schéma doit venir d'AutoMigrate, comme en production : c'est lui qui
	// fixe le nom réel des colonnes à partir des champs Go.
	if err := db.AutoMigrate(&models.WalletTransaction{}); err != nil {
		t.Fatalf("automigrate: %v", err)
	}

	start := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, 0)
	rows := []models.WalletTransaction{
		{ID: uuid.New(), UserID: "u1", Type: models.TransactionSale, RefID: "o1", OrderID: "o1", OrderNumber: "N1",
			GrossAmount: 10000, CommissionAmount: 1000, NetAmount: 9000, BillingMode: models.BillingModeCommission,
			GeniusPayFeeAmount: 125, CreatedAt: start.AddDate(0, 0, 3)},
		{ID: uuid.New(), UserID: "u1", Type: models.TransactionSale, RefID: "o2", OrderID: "o2", OrderNumber: "N2",
			GrossAmount: 20000, CommissionAmount: 2000, NetAmount: 18000, BillingMode: models.BillingModeCommission,
			GeniusPayFeeAmount: 275, CreatedAt: start.AddDate(0, 0, 9)},
		// Hors période : ne doit jamais entrer dans les totaux.
		{ID: uuid.New(), UserID: "u1", Type: models.TransactionSale, RefID: "o3", OrderID: "o3", OrderNumber: "N3",
			GrossAmount: 99000, CommissionAmount: 9900, NetAmount: 89100, BillingMode: models.BillingModeCommission,
			GeniusPayFeeAmount: 999, CreatedAt: end.AddDate(0, 0, 1)},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatalf("insertion: %v", err)
	}

	totals, err := NewSettlementRepository(db).AggregateByUser(context.Background(), start, end)
	if err != nil {
		t.Fatalf("AggregateByUser: %v", err)
	}
	if len(totals) != 1 {
		t.Fatalf("totaux attendus pour 1 marchand, obtenu %d", len(totals))
	}
	got := totals[0]
	if got.GrossAmount != 30000 || got.CommissionAmount != 3000 || got.NetAmount != 27000 || got.TransactionCount != 2 {
		t.Errorf("totaux inattendus: %+v", got)
	}
	// Le cœur de la régression : l'alias doit se mapper sur le champ Go.
	if got.GeniusPayFeeAmount != 400 {
		t.Errorf("GeniusPayFeeAmount = %d, attendu 400 (l'alias du SELECT ne se mappe pas)", got.GeniusPayFeeAmount)
	}
}
