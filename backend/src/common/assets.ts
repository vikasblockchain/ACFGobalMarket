import { stringToHex, type Hex } from 'viem';

export interface AssetDef {
  /** Short code used in the API and stored on-chain as text: bytes32("XAU"). */
  code: string;
  /** Twelve Data symbol. */
  tdSymbol: string;
  /** bytes32 id used by TradingEngine. */
  id: Hex;
}

const def = (code: string, tdSymbol: string): AssetDef => ({ code, tdSymbol, id: stringToHex(code, { size: 32 }) });

/** Every asset the platform knows. Which are live is controlled by ENABLED_ASSETS and the on-chain tradable switch. */
export const ALL_ASSETS: Record<string, AssetDef> = {
  // commodities (USD per unit)
  XAU: def('XAU', 'XAU/USD'), // gold, per troy ounce
  XAG: def('XAG', 'XAG/USD'), // silver, per troy ounce
  XPT: def('XPT', 'XPT/USD'), // platinum, per troy ounce
  XPD: def('XPD', 'XPD/USD'), // palladium, per troy ounce
  WTI: def('WTI', 'WTI/USD'), // US crude oil, per barrel
  HG: def('HG', 'HG1:Forex'), // copper, per pound
  // FX: <currency>/USD (USD per 1 unit of the currency)
  EUR: def('EUR', 'EUR/USD'),
  GBP: def('GBP', 'GBP/USD'),
  AUD: def('AUD', 'AUD/USD'),
  NZD: def('NZD', 'NZD/USD'),
  // FX: USD/<currency> (units of the currency per 1 USD). Long = the dollar strengthens.
  USDJPY: def('USDJPY', 'USD/JPY'),
  USDCHF: def('USDCHF', 'USD/CHF'),
  USDCAD: def('USDCAD', 'USD/CAD'),
  USDINR: def('USDINR', 'USD/INR'),
  USDCNH: def('USDCNH', 'USD/CNH'),
  USDSGD: def('USDSGD', 'USD/SGD'),
  USDHKD: def('USDHKD', 'USD/HKD'),
  USDKRW: def('USDKRW', 'USD/KRW'),
  USDTRY: def('USDTRY', 'USD/TRY'),
  USDZAR: def('USDZAR', 'USD/ZAR'),
  USDMXN: def('USDMXN', 'USD/MXN'),
  USDBRL: def('USDBRL', 'USD/BRL'),
  // FX crosses: <base>/<quote> (units of the quote currency per 1 base)
  EURGBP: def('EURGBP', 'EUR/GBP'), // Euro in British Pound
  EURJPY: def('EURJPY', 'EUR/JPY'), // Euro in Japanese Yen
  GBPJPY: def('GBPJPY', 'GBP/JPY'), // British Pound in Japanese Yen
  EURCHF: def('EURCHF', 'EUR/CHF'), // Euro in Swiss Franc
  EURAUD: def('EURAUD', 'EUR/AUD'), // Euro in Australian Dollar
  EURCAD: def('EURCAD', 'EUR/CAD'), // Euro in Canadian Dollar
  GBPCHF: def('GBPCHF', 'GBP/CHF'), // British Pound in Swiss Franc
  AUDJPY: def('AUDJPY', 'AUD/JPY'), // Australian Dollar in Japanese Yen
  CADJPY: def('CADJPY', 'CAD/JPY'), // Canadian Dollar in Japanese Yen
  CHFJPY: def('CHFJPY', 'CHF/JPY'), // Swiss Franc in Japanese Yen
  NZDJPY: def('NZDJPY', 'NZD/JPY'), // New Zealand Dollar in Japanese Yen
  AUDNZD: def('AUDNZD', 'AUD/NZD'), // Australian Dollar in New Zealand Dollar
  GBPAUD: def('GBPAUD', 'GBP/AUD'), // British Pound in Australian Dollar
  EURNZD: def('EURNZD', 'EUR/NZD'), // Euro in New Zealand Dollar
  AUDCAD: def('AUDCAD', 'AUD/CAD'), // Australian Dollar in Canadian Dollar
  // more USD/<currency> pairs
  USDSEK: def('USDSEK', 'USD/SEK'), // Swedish Krona per US dollar
  USDNOK: def('USDNOK', 'USD/NOK'), // Norwegian Krone per US dollar
  USDPLN: def('USDPLN', 'USD/PLN'), // Polish Zloty per US dollar
  USDHUF: def('USDHUF', 'USD/HUF'), // Hungarian Forint per US dollar
  USDCZK: def('USDCZK', 'USD/CZK'), // Czech Koruna per US dollar
  USDILS: def('USDILS', 'USD/ILS'), // Israeli Shekel per US dollar
  USDTHB: def('USDTHB', 'USD/THB'), // Thai Baht per US dollar
  USDIDR: def('USDIDR', 'USD/IDR'), // Indonesian Rupiah per US dollar
  USDMYR: def('USDMYR', 'USD/MYR'), // Malaysian Ringgit per US dollar
  USDPHP: def('USDPHP', 'USD/PHP'), // Philippine Peso per US dollar
  USDTWD: def('USDTWD', 'USD/TWD'), // Taiwan Dollar per US dollar
  USDCNY: def('USDCNY', 'USD/CNY'), // Chinese Yuan (onshore) per US dollar
  USDCLP: def('USDCLP', 'USD/CLP'), // Chilean Peso per US dollar
  USDCOP: def('USDCOP', 'USD/COP'), // Colombian Peso per US dollar
  USDPEN: def('USDPEN', 'USD/PEN'), // Peruvian Sol per US dollar
  USDRON: def('USDRON', 'USD/RON'), // Romanian Leu per US dollar
  // "goes down" versions: long USD/EUR = the euro falls against the dollar
  USDEUR: def('USDEUR', 'USD/EUR'), // Euro per US dollar: long = the Euro falls
  USDGBP: def('USDGBP', 'USD/GBP'), // British Pound per US dollar: long = the British Pound falls
  USDAUD: def('USDAUD', 'USD/AUD'), // Australian Dollar per US dollar: long = the Australian Dollar falls
  USDNZD: def('USDNZD', 'USD/NZD'), // New Zealand Dollar per US dollar: long = the New Zealand Dollar falls
  // gold in other currencies, and the gold/silver ratio
  XAUEUR: def('XAUEUR', 'XAU/EUR'), // gold priced in Euro
  XAUGBP: def('XAUGBP', 'XAU/GBP'), // gold priced in British Pound
  XAUJPY: def('XAUJPY', 'XAU/JPY'), // gold priced in Japanese Yen
  XAUXAG: def('XAUXAG', 'XAU/XAG'), // gold/silver ratio: ounces of silver per ounce of gold
  // crypto (USD), trades 24/7
  BTC: def('BTC', 'BTC/USD'), // Bitcoin, 24/7
  ETH: def('ETH', 'ETH/USD'), // Ethereum, 24/7
  XRP: def('XRP', 'XRP/USD'), // XRP, 24/7
  BNB: def('BNB', 'BNB/USD'), // BNB, 24/7
  TRX: def('TRX', 'TRX/USD'), // TRON, 24/7
  DOGE: def('DOGE', 'DOGE/USD'), // Dogecoin, 24/7
  LTC: def('LTC', 'LTC/USD'), // Litecoin, 24/7
  LINK: def('LINK', 'LINK/USD'), // Chainlink, 24/7
  DOT: def('DOT', 'DOT/USD'), // Polkadot, 24/7
  NEAR: def('NEAR', 'NEAR/USD'), // NEAR, 24/7
  XLM: def('XLM', 'XLM/USD'), // Stellar, 24/7
  AVAX: def('AVAX', 'AVAX/USD'), // Avalanche, 24/7
  UNI: def('UNI', 'UNI/USD'), // Uniswap, 24/7
};

export const assetById = (id: Hex): AssetDef | undefined =>
  Object.values(ALL_ASSETS).find((a) => a.id.toLowerCase() === id.toLowerCase());
