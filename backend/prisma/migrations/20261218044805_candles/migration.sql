-- CreateTable
CREATE TABLE "candles" (
    "asset_id" TEXT NOT NULL,
    "interval" TEXT NOT NULL,
    "open_time" TIMESTAMP(3) NOT NULL,
    "open" DECIMAL(78,0) NOT NULL,
    "high" DECIMAL(78,0) NOT NULL,
    "low" DECIMAL(78,0) NOT NULL,
    "close" DECIMAL(78,0) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candles_pkey" PRIMARY KEY ("asset_id","interval","open_time")
);
