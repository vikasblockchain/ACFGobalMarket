import { z } from 'zod';
import { getAddress, type Address, type Hex } from 'viem';

export const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'invalid address')
  .transform((a) => getAddress(a) as Address);

export const zHex = z.string().regex(/^0x[0-9a-fA-F]*$/, 'invalid hex').transform((h) => h as Hex);
export const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'invalid bytes32').transform((h) => h as Hex);

/** uint256 as a decimal string (JSON can't carry bigints). */
export const zUint = z
  .union([z.string().regex(/^\d+$/, 'must be an unsigned integer string'), z.number().int().nonnegative()])
  .transform((v) => BigInt(v))
  .refine((v) => v < 2n ** 256n, 'exceeds uint256');
