// Learning tool: how a quote signature is made and checked, step by step, with real values.
//   node scripts/signature-walkthrough.ts            (backend/.env must point at a running local chain)
// Uses a FRESH random key, never a real one. Read-only against the contract.
import { readFileSync } from 'node:fs';
import {
  concat,
  createPublicClient,
  encodeAbiParameters,
  hashTypedData,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  recoverAddress,
  stringToHex,
  toHex,
  type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { secp256k1 } from '@noble/curves/secp256k1';

const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/\s+#.*/, '').trim()]),
);
const RPC = env.RPC_URL;
const ENGINE = env.TRADING_ENGINE_ADDRESS as Hex;
const CHAIN_ID = Number(env.CHAIN_ID);
const line = (t: string) => console.log(`\n━━━ ${t} ${'━'.repeat(Math.max(0, 70 - t.length))}`);
const short = (h: string) => (h.length > 26 ? `${h.slice(0, 14)}…${h.slice(-10)}` : h);

// ─── 1. private key ────────────────────────────────────────────────────────────
line('1. PRIVATE KEY: a random 256-bit number');
const privateKey = generatePrivateKey(); // crypto.getRandomValues: the OS's secure random source
const d = BigInt(privateKey);
const n = secp256k1.CURVE.n;
console.log(`d = ${privateKey}`);
console.log(`  = ${d}  (as a number)`);
console.log(`must be 1 ≤ d < n, n = ${n}`);
console.log(`possible keys ≈ ${n.toString()[0]}.${n.toString().slice(1, 3)} × 10^${n.toString().length - 1} (more than atoms in the Earth)`);

// ─── 2. public key and address ─────────────────────────────────────────────────
line('2. PUBLIC KEY = d × G on the secp256k1 curve (one-way)');
const pub = secp256k1.getPublicKey(privateKey.slice(2), false); // 65 bytes: 0x04 ‖ x ‖ y
const x = toHex(pub.slice(1, 33));
const y = toHex(pub.slice(33));
console.log(`G (fixed, same for everyone) x = ${short(toHex(secp256k1.CURVE.Gx, { size: 32 }))}`);
console.log(`P = d·G  x = ${x}`);
console.log(`         y = ${y}`);
console.log(`check: y² ≡ x³ + 7 (mod p) → ${(BigInt(y) ** 2n - BigInt(x) ** 3n - 7n) % secp256k1.CURVE.Fp.ORDER === 0n}`);
const address = `0x${keccak256(toHex(pub.slice(1))).slice(-40)}` as Hex;
console.log(`address = last 20 bytes of keccak256(x ‖ y) = ${address}`);
console.log(`viem agrees: ${privateKeyToAccount(privateKey).address.toLowerCase() === address}`);

// ─── 3. the message: EIP-712 digest of the quote ───────────────────────────────
line('3. WHAT IS SIGNED: the EIP-712 digest of the quote');
const quote = {
  trader: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex,
  assetId: stringToHex('XAU', { size: 32 }), // the code as text, padded to 32 bytes
  acfIn: parseUnits('1100', 18),
  leverage: 10n,
  usdPrice: parseUnits('3649.77', 18),
  nonce: 123456789n,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 20),
};
console.log('quote', quote);
const domainTypehash = keccak256(toHex('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'));
const domainSeparator = keccak256(
  encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
    [domainTypehash, keccak256(toHex('ACF Trading')), keccak256(toHex('1')), BigInt(CHAIN_ID), ENGINE],
  ),
);
console.log(`domainSeparator = keccak256(typehash, "ACF Trading", "1", chainId ${CHAIN_ID}, contract ${short(ENGINE)})`);
console.log(`                = ${domainSeparator}`);
const typeString = 'OpenQuote(address trader,bytes32 assetId,uint256 acfIn,uint256 leverage,uint256 usdPrice,uint256 nonce,uint256 deadline)';
const quoteTypehash = keccak256(toHex(typeString));
const structHash = keccak256(
  encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [quoteTypehash, quote.trader, quote.assetId, quote.acfIn, quote.leverage, quote.usdPrice, quote.nonce, quote.deadline],
  ),
);
console.log(`structHash      = keccak256(OPEN_QUOTE_TYPEHASH, trader, assetId, acfIn, leverage, usdPrice, nonce, deadline)`);
console.log(`                = ${structHash}`);
const digest = keccak256(concat(['0x1901', domainSeparator, structHash]));
console.log(`digest z        = keccak256(0x19 0x01 ‖ domainSeparator ‖ structHash)`);
console.log(`                = ${digest}`);
const QUOTE_TYPES = {
  OpenQuote: [
    { name: 'trader', type: 'address' }, { name: 'assetId', type: 'bytes32' }, { name: 'acfIn', type: 'uint256' },
    { name: 'leverage', type: 'uint256' }, { name: 'usdPrice', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
  ],
} as const;
const domain = { name: 'ACF Trading', version: '1', chainId: CHAIN_ID, verifyingContract: ENGINE } as const;
console.log(`viem agrees: ${hashTypedData({ domain, types: QUOTE_TYPES, primaryType: 'OpenQuote', message: quote }) === digest}`);
const engineAbi = parseAbi([
  'struct OpenQuote { address trader; bytes32 assetId; uint256 acfIn; uint256 leverage; uint256 usdPrice; uint256 nonce; uint256 deadline; }',
  'function hashOpenQuote(OpenQuote q) view returns (bytes32)',
  'function isQuoteSigner(address account) view returns (bool)',
]);
const pc = createPublicClient({ transport: http(RPC) });
const onchain = await pc.readContract({ address: ENGINE, abi: engineAbi, functionName: 'hashOpenQuote', args: [quote] });
console.log(`the deployed contract computes the same digest: ${onchain === digest}`);

// ─── 4. signing ────────────────────────────────────────────────────────────────
line('4. SIGNING (ECDSA): needs d, produces r, s, v');
const sig = secp256k1.sign(digest.slice(2), privateKey.slice(2)); // RFC 6979: per-message secret k derived from d and z
const r = sig.r;
const s = sig.s;
const v = sig.recovery + 27;
console.log('k = secret one-time number (RFC 6979: derived from d and z, never reused)');
console.log(`R = k·G,  r = R.x mod n        = ${toHex(r, { size: 32 })}`);
console.log(`s = k⁻¹ · (z + r·d) mod n      = ${toHex(s, { size: 32 })}`);
console.log(`v = 27 + (is R.y odd?)         = ${v}`);
console.log(`low-s (s ≤ n/2, required by OpenZeppelin ECDSA): ${s <= n / 2n}`);
const signature = concat([toHex(r, { size: 32 }), toHex(s, { size: 32 }), toHex(v)]);
console.log(`signature = r ‖ s ‖ v (65 bytes) = ${signature}`);
const viemSig = await privateKeyToAccount(privateKey).signTypedData({ domain, types: QUOTE_TYPES, primaryType: 'OpenQuote', message: quote });
console.log(`viem's signTypedData gives the same bytes: ${viemSig === signature}`);
console.log('note: the signature holds only r, s, v. No key, no address, no message.');

// ─── 5. verifying: what the contract does ──────────────────────────────────────
line('5. VERIFYING (ecrecover): needs only z and r, s, v');
console.log('Q = r⁻¹ · (s·R − z·G)   → the public key that must have signed z');
const recovered = await recoverAddress({ hash: digest, signature });
console.log(`recovered address = ${recovered}`);
console.log(`equals the signer's address: ${recovered.toLowerCase() === address}`);
const backendKey = privateKeyToAccount(env.QUOTE_SIGNER_PRIVATE_KEY as Hex).address;
console.log(`contract: isQuoteSigner(${short(recovered)}) = ${await pc.readContract({ address: ENGINE, abi: engineAbi, functionName: 'isQuoteSigner', args: [recovered] })}   ← a random key: rejected`);
console.log(`contract: isQuoteSigner(${short(backendKey)}) = ${await pc.readContract({ address: ENGINE, abi: engineAbi, functionName: 'isQuoteSigner', args: [backendKey] })}   ← the backend's key (needs the new contract deployed)`);

// ─── 6. tampering ──────────────────────────────────────────────────────────────
line('6. TAMPERING: change one field, keep the signature');
const tampered = { ...quote, usdPrice: parseUnits('3000', 18) };
const tDigest = hashTypedData({ domain, types: QUOTE_TYPES, primaryType: 'OpenQuote', message: tampered });
const tRecovered = await recoverAddress({ hash: tDigest, signature });
console.log(`price 3649.77 → 3000: digest ${short(tDigest)}`);
console.log(`recovered address = ${tRecovered}  (a random address nobody controls)`);
console.log(`still the signer? ${tRecovered.toLowerCase() === address}  → contract reverts InvalidQuoteSigner`);
const otherChain = hashTypedData({ domain: { ...domain, chainId: 137 }, types: QUOTE_TYPES, primaryType: 'OpenQuote', message: quote });
console.log(`same quote, but chainId 137: recovered ${await recoverAddress({ hash: otherChain, signature })} → rejected too`);
