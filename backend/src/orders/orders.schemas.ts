import { z } from 'zod';
import { zAddress, zBytes32, zUint } from '../common/schemas.js';

/** Ask for a buy quote. No signature: only `trader` can send the quoted transaction. */
export const openQuoteSchema = z.object({
  trader: zAddress,
  assetId: zBytes32,
  acfIn: zUint,
  // 1x always; 5x below 1000 ACF; 10x at or above (the contract checks the same rule)
  leverage: z.coerce.number().int().min(1).max(100).default(1),
});

/** Ask for a quote to sell the whole position `tradeId`. */
export const closeQuoteSchema = z.object({
  trader: zAddress,
  tradeId: zUint,
});

export const listOrdersSchema = z.object({
  wallet: zAddress,
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type OpenQuoteBody = z.infer<typeof openQuoteSchema>;
export type CloseQuoteBody = z.infer<typeof closeQuoteSchema>;
