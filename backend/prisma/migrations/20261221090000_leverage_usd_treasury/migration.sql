-- AlterEnum
ALTER TYPE "TradeStatus" ADD VALUE 'LIQUIDATED';

-- AlterTable
ALTER TABLE "trades" ADD COLUMN     "entry_acf_usd" DECIMAL(78,0),
ADD COLUMN     "exit_acf_usd" DECIMAL(78,0),
ADD COLUMN     "leverage" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "liquidation_usd" DECIMAL(78,0),
ADD COLUMN     "liquidator" TEXT,
ADD COLUMN     "margin" DECIMAL(78,0),
ADD COLUMN     "margin_usd" DECIMAL(78,0),
ADD COLUMN     "pnl_usd" DECIMAL(78,0);

-- CreateTable
CREATE TABLE "treasury_entries" (
    "chain_id" INTEGER NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "log_index" INTEGER NOT NULL,
    "treasury" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "trade_id" DECIMAL(78,0),
    "asset_id" TEXT,
    "amount" DECIMAL(78,0) NOT NULL,
    "block_number" BIGINT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treasury_entries_pkey" PRIMARY KEY ("chain_id","tx_hash","log_index")
);

-- CreateIndex
CREATE INDEX "treasury_entries_chain_id_at_idx" ON "treasury_entries"("chain_id", "at" DESC);

-- CreateIndex
CREATE INDEX "treasury_entries_account_idx" ON "treasury_entries"("account");

