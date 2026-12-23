-- Trades and indexer progress are scoped by engine address, so a redeployed TradingEngine on the
-- same chain (which numbers its trades from #1 again) never collides with the old engine's rows.
-- Additive: no row is deleted. Existing rows get the engine that created them.

ALTER TABLE "trades" ADD COLUMN "engine" TEXT NOT NULL DEFAULT '';
UPDATE "trades" SET "engine" = '0x9a7e080fb072917eb328a92520bb820222505585' WHERE "chain_id" = 80002; -- first Amoy engine
UPDATE "trades" SET "engine" = '0xcf7ed3acca5a467e9e704c703e8d87f634fb0fc9' WHERE "chain_id" = 31337; -- local chain
ALTER TABLE "trades" ALTER COLUMN "engine" DROP DEFAULT;
ALTER TABLE "trades" DROP CONSTRAINT "trades_pkey";
ALTER TABLE "trades" ADD CONSTRAINT "trades_pkey" PRIMARY KEY ("chain_id", "engine", "trade_id");

ALTER TABLE "indexer_state" ADD COLUMN "engine" TEXT NOT NULL DEFAULT '';
UPDATE "indexer_state" SET "engine" = '0x9a7e080fb072917eb328a92520bb820222505585' WHERE "chain_id" = 80002;
UPDATE "indexer_state" SET "engine" = '0xcf7ed3acca5a467e9e704c703e8d87f634fb0fc9' WHERE "chain_id" = 31337;
ALTER TABLE "indexer_state" ALTER COLUMN "engine" DROP DEFAULT;
ALTER TABLE "indexer_state" DROP CONSTRAINT "indexer_state_pkey";
ALTER TABLE "indexer_state" ADD CONSTRAINT "indexer_state_pkey" PRIMARY KEY ("chain_id", "engine");
