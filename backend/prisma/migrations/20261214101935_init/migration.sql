-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('OPEN', 'CLOSE');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUBMITTED', 'EXECUTED', 'FAILED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TradeStatus" AS ENUM ('OPEN', 'CLOSED', 'REFUNDED');

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "wallet" TEXT NOT NULL,
    "type" "OrderType" NOT NULL,
    "asset_id" TEXT,
    "trade_id" DECIMAL(78,0),
    "acf_in" DECIMAL(78,0),
    "max_entry_price" DECIMAL(78,0),
    "min_payout" DECIMAL(78,0),
    "nonce" DECIMAL(78,0) NOT NULL,
    "deadline" TIMESTAMP(3) NOT NULL,
    "signature" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "fail_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "exec_usd_price" DECIMAL(78,0),
    "tx_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trades" (
    "chain_id" INTEGER NOT NULL,
    "trade_id" DECIMAL(78,0) NOT NULL,
    "wallet" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "status" "TradeStatus" NOT NULL,
    "acf_in" DECIMAL(78,0) NOT NULL,
    "units" DECIMAL(78,0) NOT NULL,
    "entry_price" DECIMAL(78,0) NOT NULL,
    "entry_usd" DECIMAL(78,0) NOT NULL,
    "max_payout" DECIMAL(78,0) NOT NULL,
    "open_fee" DECIMAL(78,0) NOT NULL,
    "exec_fee_open" DECIMAL(78,0) NOT NULL,
    "open_nonce" DECIMAL(78,0) NOT NULL,
    "open_tx" TEXT NOT NULL,
    "open_block" BIGINT NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL,
    "exit_price" DECIMAL(78,0),
    "exit_usd" DECIMAL(78,0),
    "payout" DECIMAL(78,0),
    "pnl" DECIMAL(78,0),
    "close_fee" DECIMAL(78,0),
    "exec_fee_close" DECIMAL(78,0),
    "close_tx" TEXT,
    "close_block" BIGINT,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "trades_pkey" PRIMARY KEY ("chain_id","trade_id")
);

-- CreateTable
CREATE TABLE "chain_events" (
    "chain_id" INTEGER NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "log_index" INTEGER NOT NULL,
    "block_number" BIGINT NOT NULL,
    "event_name" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_events_pkey" PRIMARY KEY ("chain_id","tx_hash","log_index")
);

-- CreateTable
CREATE TABLE "indexer_state" (
    "chain_id" INTEGER NOT NULL,
    "last_block" BIGINT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "indexer_state_pkey" PRIMARY KEY ("chain_id")
);

-- CreateTable
CREATE TABLE "price_ticks" (
    "id" BIGSERIAL NOT NULL,
    "asset_id" TEXT NOT NULL,
    "usd_price" DECIMAL(78,0) NOT NULL,
    "tick_at" TIMESTAMP(3) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_ticks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");

-- CreateIndex
CREATE INDEX "orders_wallet_created_at_idx" ON "orders"("wallet", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_chain_id_wallet_nonce_key" ON "orders"("chain_id", "wallet", "nonce");

-- CreateIndex
CREATE INDEX "trades_wallet_opened_at_idx" ON "trades"("wallet", "opened_at" DESC);

-- CreateIndex
CREATE INDEX "trades_asset_id_status_idx" ON "trades"("asset_id", "status");

-- CreateIndex
CREATE INDEX "price_ticks_asset_id_tick_at_idx" ON "price_ticks"("asset_id", "tick_at" DESC);
