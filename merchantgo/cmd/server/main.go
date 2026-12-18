// Package main démarre le service Merchantgo : onboarding et workflow de
// validation KYC des marchands Skignas Business (koli-business →
// candidature ; koli-admin → instruction).
package main

import (
	"context"
	"errors"
	"net/http"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"go.uber.org/zap"

	"merchantgo/internal/backendapi"
	"merchantgo/internal/config"
	"merchantgo/internal/database"
	"merchantgo/internal/handlers"
	"merchantgo/internal/middleware"
	"merchantgo/internal/repository"
	"merchantgo/internal/routes"
	"merchantgo/internal/services"
	"merchantgo/internal/utils"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		panic("chargement configuration: " + err.Error())
	}

	logger, err := utils.NewLogger(cfg.Env)
	if err != nil {
		panic("initialisation logger: " + err.Error())
	}
	defer logger.Sync()

	if cfg.JWTSecret == "" || cfg.AdminAPIKey == "" {
		logger.Warn("JWT_SECRET ou ADMIN_API_KEY absent — authentification incomplète")
	}
	if cfg.DiditWebhookSecret == "" {
		logger.Warn("DIDIT_WEBHOOK_SECRET absent — tous les webhooks Didit seront rejetés")
	}

	// Diagnostic GeniusPay : sans ça, un 401 INVALID_API_KEY reste une
	// énigme (clé fausse ? mauvais env ? espace parasite ?). On logue
	// l'environnement actif et la cohérence du préfixe de clé — JAMAIS la
	// valeur de la clé elle-même.
	if cfg.GeniusPayConfigured() {
		matches, expected := cfg.GeniusPayEnvMatchesKey()
		if !matches {
			logger.Error("⚠️ GeniusPay : préfixe de clé incohérent avec l'environnement",
				zap.String("env", cfg.GeniusPayEnv),
				zap.String("prefix_attendu", expected),
				zap.String("conseil", "vérifiez que la clé dans GENIUSPAY_API_KEY_"+strings.ToUpper(cfg.GeniusPayEnv)+" commence bien par "+expected),
			)
		} else {
			logger.Info("GeniusPay configuré", zap.String("env", cfg.GeniusPayEnv))
		}
	} else {
		logger.Warn("GeniusPay non configuré — paiements en ligne indisponibles",
			zap.String("env_attendu", cfg.GeniusPayEnv))
	}

	db, err := database.Connect(cfg.DatabaseURL, cfg.IsProduction())
	if err != nil {
		logger.Fatal("connexion base de données échouée", zap.Error(err))
	}
	if err := database.Migrate(db); err != nil {
		logger.Fatal("migration échouée", zap.Error(err))
	}
	logger.Info("base de données connectée et migrée")

	if err := database.SeedDefaultPlans(db); err != nil {
		logger.Fatal("seed des plans d'abonnement échoué", zap.Error(err))
	}

	repo := repository.NewApplicationRepository(db)
	appService := services.NewApplicationService(repo, logger)
	appHandler := handlers.NewApplicationHandler(appService, logger)
	adminHandler := handlers.NewAdminHandler(appService, logger)

	diditEventRepo := repository.NewDiditEventRepository(db)
	kycService := services.NewKycService(diditEventRepo, repo, logger)
	kycWebhookHandler := handlers.NewKycWebhookHandler(kycService, cfg, logger)

	planRepo := repository.NewSubscriptionPlanRepository(db)
	planService := services.NewSubscriptionPlanService(planRepo, logger)
	planHandler := handlers.NewSubscriptionPlanHandler(planService, logger)

	billingRepo := repository.NewBillingRepository(db)
	billingService := services.NewBillingService(billingRepo, planRepo, logger)
	billingHandler := handlers.NewBillingHandler(billingService, cfg, logger)

	walletRepo := repository.NewWalletRepository(db)
	walletService := services.NewWalletService(walletRepo, billingService, cfg, logger)
	walletHandler := handlers.NewWalletHandler(walletService, logger)

	payoutMethodRepo := repository.NewPayoutMethodRepository(db)
	payoutMethodService := services.NewPayoutMethodService(payoutMethodRepo)
	payoutMethodHandler := handlers.NewPayoutMethodHandler(payoutMethodService, logger)

	settlementRepo := repository.NewSettlementRepository(db)
	settlementService := services.NewSettlementService(settlementRepo, payoutMethodRepo, cfg, logger)
	settlementHandler := handlers.NewSettlementHandler(settlementService, logger)

	if !cfg.GeniusPayConfigured() {
		logger.Warn("clés GeniusPay absentes pour l'environnement actif — paiement en ligne indisponible", zap.String("env", cfg.GeniusPayEnv))
	}
	if cfg.WinipayerConfigured() {
		// Legacy : encore utile tant que des transactions WiniPayer créées
		// avant la bascule restent en attente (voir payment_handler.go).
		logger.Info("clés WiniPayer présentes (legacy) — sert uniquement les transactions déjà en attente", zap.String("env", cfg.WinipayerEnv))
	}
	backendClient := backendapi.NewClient(cfg.BackendURL, cfg.MerchantgoCallbackSecret)
	if !backendClient.Configured() {
		logger.Warn("KOLI_BACKEND_URL ou MERCHANTGO_CALLBACK_SECRET absent — confirmation de commande vers backend/ désactivée")
	}
	paymentRepo := repository.NewPaymentRepository(db)
	paymentService := services.NewPaymentService(paymentRepo, cfg, backendClient, logger)

	// Worker de création de paiement GeniusPay asynchrone : traite les
	// PaymentIntent en state=processing en background. Voir
	// services/payment_worker.go.
	paymentWorker := services.NewPaymentWorker(
		paymentRepo,
		paymentService, // implémente GeniusPayClientCreator (NewGeniusPayClient)
		logger,
		time.Duration(cfg.PaymentWorkerInterval)*time.Second,
		cfg.PaymentWorkerMaxAttempts,
		time.Duration(cfg.PaymentWorkerLockDuration)*time.Second,
		time.Duration(cfg.PaymentWorkerBaseBackoff)*time.Second,
	)
	// Contexte dédié au worker : annulé à l'arrêt du serveur pour une
	// fermeture propre (le worker termine le job en cours puis sort).
	workerCtx, workerCancel := context.WithCancel(context.Background())
	go paymentWorker.Run(workerCtx)

	subscriptionInvoiceRepo := repository.NewSubscriptionInvoiceRepository(db)
	subscriptionBillingService := services.NewSubscriptionBillingService(subscriptionInvoiceRepo, billingRepo, cfg, backendClient, logger)
	subscriptionInvoiceHandler := handlers.NewSubscriptionInvoiceHandler(subscriptionBillingService, logger)

	paymentHandler := handlers.NewPaymentHandler(paymentService, subscriptionBillingService, cfg, logger)

	// Idempotence des écritures (en-tête Idempotency-Key) — voir middleware/idempotency.go
	idempotency := middleware.Idempotency(repository.NewIdempotencyRepository(db), logger, middleware.IdempotencyOptions{})
	router := routes.Setup(cfg, appHandler, adminHandler, kycWebhookHandler, billingHandler, walletHandler, planHandler, paymentHandler, settlementHandler, payoutMethodHandler, subscriptionInvoiceHandler, idempotency, logger)

	// Facturation d'abonnement — cycle AUTOMATIQUE (génération, relance des
	// liens expirés, suspension après délai de grâce, réactivation au
	// paiement), voir SubscriptionBillingService.RunCycle. Lancé une fois
	// immédiatement (ne pas attendre 6h après un déploiement), puis toutes
	// les 6h — même cadence que le poller de relevés mensuels côté backend/.
	go func() {
		ctx := context.Background()
		subscriptionBillingService.RunCycle(ctx)
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			subscriptionBillingService.RunCycle(ctx)
		}
	}()

	srv := &http.Server{
		Addr:        ":" + cfg.Port,
		Handler:     router,
		ReadTimeout: 30 * time.Second,
		// La création de paiement est asynchrone : la réponse HTTP reste
		// courte et ne doit pas attendre les 60 secondes du provider.
		WriteTimeout: 30 * time.Second,
		IdleTimeout:  120 * time.Second,
	}

	go func() {
		logger.Info("serveur démarré", zap.String("port", cfg.Port), zap.String("env", cfg.Env))
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Fatal("échec du serveur", zap.Error(err))
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	logger.Info("arrêt en cours...")
	// On annule d'abord le worker pour qu'il termine le job en cours et
	// s'arrête proprement, avant d'éteindre le serveur HTTP.
	workerCancel()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("arrêt forcé", zap.Error(err))
	}
	logger.Info("serveur arrêté proprement")
}
