export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
/** The first RPC in VITE_RPC_URL (it may list fallbacks, comma separated; see lib/chain.ts). */
export const RPC_URL: string = (import.meta.env.VITE_RPC_URL ?? 'http://127.0.0.1:8545').split(',')[0].trim();
