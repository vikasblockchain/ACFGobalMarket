import { stringToHex, type Hex } from 'viem';

/** Asset code -> Twelve Data symbol. Must match backend/src/common/assets.ts and the on-chain ids. */
const SYMBOLS: Record<string, string> = {
  XAU: 'XAU/USD',
  XAG: 'XAG/USD',
  XPT: 'XPT/USD',
  XPD: 'XPD/USD',
  WTI: 'WTI/USD',
  HG: 'HG1:Forex',
  EUR: 'EUR/USD',
  GBP: 'GBP/USD',
  AUD: 'AUD/USD',
  NZD: 'NZD/USD',
  USDJPY: 'USD/JPY',
  USDCHF: 'USD/CHF',
  USDCAD: 'USD/CAD',
  USDINR: 'USD/INR',
  USDCNH: 'USD/CNH',
  USDSGD: 'USD/SGD',
  USDHKD: 'USD/HKD',
  USDKRW: 'USD/KRW',
  USDTRY: 'USD/TRY',
  USDZAR: 'USD/ZAR',
  USDMXN: 'USD/MXN',
  USDBRL: 'USD/BRL',
  // FX crosses: <base>/<quote> (units of the quote currency per 1 base)
  EURGBP: 'EUR/GBP',
  EURJPY: 'EUR/JPY',
  GBPJPY: 'GBP/JPY',
  EURCHF: 'EUR/CHF',
  EURAUD: 'EUR/AUD',
  EURCAD: 'EUR/CAD',
  GBPCHF: 'GBP/CHF',
  AUDJPY: 'AUD/JPY',
  CADJPY: 'CAD/JPY',
  CHFJPY: 'CHF/JPY',
  NZDJPY: 'NZD/JPY',
  AUDNZD: 'AUD/NZD',
  GBPAUD: 'GBP/AUD',
  EURNZD: 'EUR/NZD',
  AUDCAD: 'AUD/CAD',
  // more USD/<currency> pairs
  USDSEK: 'USD/SEK',
  USDNOK: 'USD/NOK',
  USDPLN: 'USD/PLN',
  USDHUF: 'USD/HUF',
  USDCZK: 'USD/CZK',
  USDILS: 'USD/ILS',
  USDTHB: 'USD/THB',
  USDIDR: 'USD/IDR',
  USDMYR: 'USD/MYR',
  USDPHP: 'USD/PHP',
  USDTWD: 'USD/TWD',
  USDCNY: 'USD/CNY',
  USDCLP: 'USD/CLP',
  USDCOP: 'USD/COP',
  USDPEN: 'USD/PEN',
  USDRON: 'USD/RON',
  // "goes down" versions: long USD/EUR = the euro falls against the dollar
  USDEUR: 'USD/EUR',
  USDGBP: 'USD/GBP',
  USDAUD: 'USD/AUD',
  USDNZD: 'USD/NZD',
  // gold in other currencies, and the gold/silver ratio
  XAUEUR: 'XAU/EUR',
  XAUGBP: 'XAU/GBP',
  XAUJPY: 'XAU/JPY',
  XAUXAG: 'XAU/XAG',
  // crypto (USD), trades 24/7
  BTC: 'BTC/USD',
  ETH: 'ETH/USD',
  XRP: 'XRP/USD',
  BNB: 'BNB/USD',
  TRX: 'TRX/USD',
  DOGE: 'DOGE/USD',
  LTC: 'LTC/USD',
  LINK: 'LINK/USD',
  DOT: 'DOT/USD',
  NEAR: 'NEAR/USD',
  XLM: 'XLM/USD',
  AVAX: 'AVAX/USD',
  UNI: 'UNI/USD',
};

export interface Asset {
  code: string;
  symbol: string;
  /** bytes32(code) as text, the TradingEngine asset id. */
  id: Hex;
}

export const ASSETS: Record<string, Asset> = Object.fromEntries(
  Object.entries(SYMBOLS).map(([code, symbol]) => [code, { code, symbol, id: stringToHex(code, { size: 32 }) }]),
);
