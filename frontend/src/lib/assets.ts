import { fmt } from './format';

export type AssetGroup = 'Metals' | 'Energy' | 'Forex' | 'Crypto';

export interface AssetInfo {
  /** Pair as traders know it: "XAU/USD", "USD/JPY". */
  pair: string;
  name: string;
  group: AssetGroup;
  icon: string;
  /** Decimal places for prices. */
  dp: number;
  /** Short unit shown next to quantities ("oz", "bbl", "units"). */
  unit: string;
  /** Plain-language quantity ("ounces of silver", "barrels of oil"). */
  unitLong: string;
  /** What one price quote is for: "per ounce", "per barrel". */
  per: string;
  /** Currency the price is in. USD for most; the foreign currency for USD/xxx pairs. */
  quote: string;
  /** What a long (buy) position profits from, in plain words. */
  upMeans: string;
}

const metal = (pair: string, name: string, icon: string, dp: number): AssetInfo => ({
  pair, name, group: 'Metals', icon, dp, unit: 'oz', unitLong: `ounces of ${name.toLowerCase()}`, per: 'per ounce', quote: 'USD',
  upMeans: `${name.toLowerCase()} goes up`,
});
/** <currency>/USD: the price is USD per 1 unit of that currency, so you hold the currency. */
const ccy = (code: string, name: string, plural: string, icon: string): AssetInfo => ({
  pair: `${code}/USD`, name, group: 'Forex', icon, dp: 5, unit: code, unitLong: plural, per: `per ${name.toLowerCase().replace(/^(british |australian |new zealand )/, '')}`, quote: 'USD',
  upMeans: `the ${name} strengthens against the US dollar`,
});
const CCY: Record<string, string> = {
  EUR: 'Euro', GBP: 'British Pound', JPY: 'Japanese Yen', CHF: 'Swiss Franc', AUD: 'Australian Dollar',
  CAD: 'Canadian Dollar', NZD: 'New Zealand Dollar',
};
/** <base>/<quote> cross: the price is <quote> per 1 <base>. Long = the base strengthens. */
const cross = (base: string, quote: string, icon: string, dp: number): AssetInfo => ({
  pair: `${base}/${quote}`, name: `${CCY[base]} / ${CCY[quote]}`, group: 'Forex', icon, dp, unit: base,
  unitLong: `${base} (${CCY[base]})`, per: `per ${base}`, quote,
  upMeans: `the ${CCY[base]} strengthens against the ${CCY[quote]}`,
});
/** A metal priced in another currency (XAU/EUR = euros per ounce of gold). */
const metalIn = (pair: string, name: string, icon: string, dp: number, quote: string): AssetInfo => ({
  ...metal(pair, name, icon, dp), name: `${name} in ${CCY[quote] ?? quote}`, quote,
  upMeans: `${name.toLowerCase()} goes up in ${CCY[quote] ?? quote}`,
});
/** Crypto against the US dollar. Trades 24/7. */
const coin = (code: string, name: string, dp: number): AssetInfo => ({
  pair: `${code}/USD`, name, group: 'Crypto', icon: '🪙', dp, unit: code, unitLong: `${code} (${name})`,
  per: `per ${code}`, quote: 'USD', upMeans: `${name} goes up`,
});
/** USD/<currency>: the price is <currency> per 1 USD. Long = the dollar strengthens. */
const usdPair = (code: string, name: string, icon: string, dp: number): AssetInfo => ({
  pair: `USD/${code}`, name: `US Dollar / ${name}`, group: 'Forex', icon, dp, unit: 'units', unitLong: `units of USD/${code}`, per: 'per unit', quote: code,
  upMeans: `the US dollar strengthens against the ${name}`,
});

export const ASSET_INFO: Record<string, AssetInfo> = {
  XAU: metal('XAU/USD', 'Gold', '🥇', 2),
  XAG: metal('XAG/USD', 'Silver', '🥈', 3),
  XPT: metal('XPT/USD', 'Platinum', '⚪', 2),
  XPD: metal('XPD/USD', 'Palladium', '🔘', 2),
  WTI: { pair: 'WTI/USD', name: 'US Crude Oil', group: 'Energy', icon: '🛢️', dp: 2, unit: 'bbl', unitLong: 'barrels of oil', per: 'per barrel', quote: 'USD', upMeans: 'the oil price goes up' },
  HG: { pair: 'COPPER', name: 'Copper', group: 'Metals', icon: '🟤', dp: 4, unit: 'lb', unitLong: 'pounds of copper', per: 'per pound', quote: 'USD', upMeans: 'copper goes up' },
  EUR: ccy('EUR', 'Euro', 'euros', '🇪🇺'),
  GBP: ccy('GBP', 'British Pound', 'pounds sterling', '🇬🇧'),
  AUD: ccy('AUD', 'Australian Dollar', 'Australian dollars', '🇦🇺'),
  NZD: ccy('NZD', 'New Zealand Dollar', 'New Zealand dollars', '🇳🇿'),
  USDJPY: usdPair('JPY', 'Japanese Yen', '🇯🇵', 3),
  USDCHF: usdPair('CHF', 'Swiss Franc', '🇨🇭', 5),
  USDCAD: usdPair('CAD', 'Canadian Dollar', '🇨🇦', 5),
  USDINR: usdPair('INR', 'Indian Rupee', '🇮🇳', 4),
  USDCNH: usdPair('CNH', 'Chinese Yuan', '🇨🇳', 4),
  USDSGD: usdPair('SGD', 'Singapore Dollar', '🇸🇬', 5),
  USDHKD: usdPair('HKD', 'Hong Kong Dollar', '🇭🇰', 5),
  USDKRW: usdPair('KRW', 'South Korean Won', '🇰🇷', 2),
  USDTRY: usdPair('TRY', 'Turkish Lira', '🇹🇷', 4),
  USDZAR: usdPair('ZAR', 'South African Rand', '🇿🇦', 4),
  USDMXN: usdPair('MXN', 'Mexican Peso', '🇲🇽', 4),
  USDBRL: usdPair('BRL', 'Brazilian Real', '🇧🇷', 4),
  // FX crosses: <base>/<quote> (units of the quote currency per 1 base)
  EURGBP: cross('EUR', 'GBP', '🇪🇺', 5),
  EURJPY: cross('EUR', 'JPY', '🇪🇺', 3),
  GBPJPY: cross('GBP', 'JPY', '🇬🇧', 3),
  EURCHF: cross('EUR', 'CHF', '🇪🇺', 5),
  EURAUD: cross('EUR', 'AUD', '🇪🇺', 5),
  EURCAD: cross('EUR', 'CAD', '🇪🇺', 5),
  GBPCHF: cross('GBP', 'CHF', '🇬🇧', 5),
  AUDJPY: cross('AUD', 'JPY', '🇦🇺', 3),
  CADJPY: cross('CAD', 'JPY', '🇨🇦', 3),
  CHFJPY: cross('CHF', 'JPY', '🇨🇭', 3),
  NZDJPY: cross('NZD', 'JPY', '🇳🇿', 3),
  AUDNZD: cross('AUD', 'NZD', '🇦🇺', 5),
  GBPAUD: cross('GBP', 'AUD', '🇬🇧', 5),
  EURNZD: cross('EUR', 'NZD', '🇪🇺', 5),
  AUDCAD: cross('AUD', 'CAD', '🇦🇺', 5),
  // more USD/<currency> pairs
  USDSEK: usdPair('SEK', 'Swedish Krona', '🇸🇪', 4),
  USDNOK: usdPair('NOK', 'Norwegian Krone', '🇳🇴', 4),
  USDPLN: usdPair('PLN', 'Polish Zloty', '🇵🇱', 4),
  USDHUF: usdPair('HUF', 'Hungarian Forint', '🇭🇺', 2),
  USDCZK: usdPair('CZK', 'Czech Koruna', '🇨🇿', 3),
  USDILS: usdPair('ILS', 'Israeli Shekel', '🇮🇱', 4),
  USDTHB: usdPair('THB', 'Thai Baht', '🇹🇭', 3),
  USDIDR: usdPair('IDR', 'Indonesian Rupiah', '🇮🇩', 1),
  USDMYR: usdPair('MYR', 'Malaysian Ringgit', '🇲🇾', 4),
  USDPHP: usdPair('PHP', 'Philippine Peso', '🇵🇭', 3),
  USDTWD: usdPair('TWD', 'Taiwan Dollar', '🇹🇼', 3),
  USDCNY: usdPair('CNY', 'Chinese Yuan (onshore)', '🇨🇳', 4),
  USDCLP: usdPair('CLP', 'Chilean Peso', '🇨🇱', 2),
  USDCOP: usdPair('COP', 'Colombian Peso', '🇨🇴', 1),
  USDPEN: usdPair('PEN', 'Peruvian Sol', '🇵🇪', 4),
  USDRON: usdPair('RON', 'Romanian Leu', '🇷🇴', 4),
  // "goes down" versions: long USD/EUR = the euro falls against the dollar
  USDEUR: usdPair('EUR', 'Euro', '🇪🇺', 5),
  USDGBP: usdPair('GBP', 'British Pound', '🇬🇧', 5),
  USDAUD: usdPair('AUD', 'Australian Dollar', '🇦🇺', 5),
  USDNZD: usdPair('NZD', 'New Zealand Dollar', '🇳🇿', 5),
  // gold in other currencies, and the gold/silver ratio
  XAUEUR: metalIn('XAU/EUR', 'Gold', '🥇', 2, 'EUR'),
  XAUGBP: metalIn('XAU/GBP', 'Gold', '🥇', 2, 'GBP'),
  XAUJPY: metalIn('XAU/JPY', 'Gold', '🥇', 1, 'JPY'),
  XAUXAG: { pair: 'XAU/XAG', name: 'Gold / Silver ratio', group: 'Metals', icon: '⚖️', dp: 3, unit: 'units', unitLong: 'units of the gold/silver ratio', per: 'per unit', quote: 'oz silver', upMeans: 'gold outperforms silver' },
  // crypto (USD), trades 24/7
  BTC: coin('BTC', 'Bitcoin', 2),
  ETH: coin('ETH', 'Ethereum', 2),
  XRP: coin('XRP', 'XRP', 4),
  BNB: coin('BNB', 'BNB', 2),
  TRX: coin('TRX', 'TRON', 5),
  DOGE: coin('DOGE', 'Dogecoin', 5),
  LTC: coin('LTC', 'Litecoin', 2),
  LINK: coin('LINK', 'Chainlink', 3),
  DOT: coin('DOT', 'Polkadot', 3),
  NEAR: coin('NEAR', 'NEAR', 3),
  XLM: coin('XLM', 'Stellar', 5),
  AVAX: coin('AVAX', 'Avalanche', 3),
  UNI: coin('UNI', 'Uniswap', 3),
};

export const assetInfo = (code: string): AssetInfo =>
  ASSET_INFO[code] ?? { pair: code, name: code, group: 'Forex', icon: '•', dp: 4, unit: code, unitLong: code, per: 'per unit', quote: 'USD', upMeans: 'the price goes up' };

/** Price with its currency: "$3,683.10" or "155.234 JPY". `v` is an 18-decimal bigint/string. */
export function priceText(code: string, v: bigint | string | null | undefined) {
  const a = assetInfo(code);
  if (v == null) return '—';
  return a.quote === 'USD' ? `$${fmt(v, a.dp, true)}` : `${fmt(v, a.dp, true)} ${a.quote}`;
}

/** "1m 12s", "3h 5m", "2d 4h" */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return r ? `${m}m ${r}s` : `${m}m`;
  return `${r}s`;
}

/** "0.270140 oz gold" / "930.99 euros" / "6.45 units of USD/JPY" */
export function amountOf(code: string, units: string) {
  const a = assetInfo(code);
  return a.unit === 'oz' ? `${units} oz ${a.name.toLowerCase()}` : `${units} ${a.unitLong}`;
}

/** Exchange-style coin badge for each market: element symbol for metals, currency symbol for FX. */
export interface Badge { text: string; bg: string; fg: string; usd: boolean; drop?: boolean }

const metalBadge = (text: string, a: string, b: string, c: string, fg: string): Badge => ({ text, bg: `linear-gradient(135deg, ${a}, ${b} 55%, ${c})`, fg, usd: false });
const fx = (text: string, bg: string, fg = '#fff'): Badge => ({ text, bg, fg, usd: true });
const coinBadge = (text: string, bg: string): Badge => ({ text, bg, fg: '#fff', usd: false });

const BADGES: Record<string, Badge> = {
  XAU: metalBadge('Au', '#fbe7a1', '#e0ac1c', '#a8760a', '#3a2800'),
  XAG: metalBadge('Ag', '#f6f8fa', '#bcc3cb', '#7f8790', '#1f242b'),
  XPT: metalBadge('Pt', '#eef2f6', '#a9b6c4', '#6d7c8c', '#18212c'),
  XPD: metalBadge('Pd', '#e4e8ec', '#9da6b0', '#5d6771', '#171c22'),
  HG: metalBadge('Cu', '#f6bd96', '#c8703f', '#87391a', '#2a0f02'),
  WTI: { text: '', bg: 'linear-gradient(135deg, #3b4048, #14171c)', fg: '#f0b90b', usd: false, drop: true },
  EUR: fx('€', '#1f4fd1'),
  GBP: fx('£', '#6d35d6'),
  AUD: fx('A$', '#00843d'),
  NZD: fx('NZ$', '#23262b'),
  USDJPY: fx('¥', '#f4f4f4', '#bc002d'),
  USDCHF: fx('Fr', '#d52b1e'),
  USDCAD: fx('C$', '#e0342b'),
  USDINR: fx('₹', '#ff9933', '#1d1200'),
  USDCNH: fx('¥', '#de2910', '#ffde00'),
  USDSGD: fx('S$', '#ef3340'),
  USDHKD: fx('HK$', '#a3121b'),
  USDKRW: fx('₩', '#003478'),
  USDTRY: fx('₺', '#e30a17'),
  USDZAR: fx('R', '#007a4d'),
  USDMXN: fx('$', '#006847'),
  USDBRL: fx('R$', '#009c3b', '#ffdf00'),
  // FX crosses: <base>/<quote> (units of the quote currency per 1 base)
  EURGBP: fx('€', '#1f4fd1'),
  EURJPY: fx('€', '#1f4fd1'),
  GBPJPY: fx('£', '#6d35d6'),
  EURCHF: fx('€', '#1f4fd1'),
  EURAUD: fx('€', '#1f4fd1'),
  EURCAD: fx('€', '#1f4fd1'),
  GBPCHF: fx('£', '#6d35d6'),
  AUDJPY: fx('A$', '#00843d'),
  CADJPY: fx('C$', '#e0342b'),
  CHFJPY: fx('Fr', '#d52b1e'),
  NZDJPY: fx('NZ$', '#23262b'),
  AUDNZD: fx('A$', '#00843d'),
  GBPAUD: fx('£', '#6d35d6'),
  EURNZD: fx('€', '#1f4fd1'),
  AUDCAD: fx('A$', '#00843d'),
  // more USD/<currency> pairs
  USDSEK: fx('kr', '#006aa7'),
  USDNOK: fx('kr', '#ba0c2f'),
  USDPLN: fx('zł', '#dc143c'),
  USDHUF: fx('Ft', '#436f4d'),
  USDCZK: fx('Kč', '#11457e'),
  USDILS: fx('₪', '#0038b8'),
  USDTHB: fx('฿', '#2d2a4a'),
  USDIDR: fx('Rp', '#ce1126'),
  USDMYR: fx('RM', '#010066'),
  USDPHP: fx('₱', '#0038a8'),
  USDTWD: fx('NT$', '#000095'),
  USDCNY: fx('¥', '#b8211a'),
  USDCLP: fx('$', '#0039a6'),
  USDCOP: fx('$', '#003893'),
  USDPEN: fx('S/', '#d91023'),
  USDRON: fx('lei', '#002b7f'),
  // "goes down" versions: long USD/EUR = the euro falls against the dollar
  USDEUR: fx('€', '#1f4fd1'),
  USDGBP: fx('£', '#6d35d6'),
  USDAUD: fx('A$', '#00843d'),
  USDNZD: fx('NZ$', '#23262b'),
  // gold in other currencies, and the gold/silver ratio
  XAUEUR: metalBadge('Au', '#fbe7a1', '#e0ac1c', '#a8760a', '#3a2800'),
  XAUGBP: metalBadge('Au', '#fbe7a1', '#e0ac1c', '#a8760a', '#3a2800'),
  XAUJPY: metalBadge('Au', '#fbe7a1', '#e0ac1c', '#a8760a', '#3a2800'),
  XAUXAG: metalBadge('Au/Ag', '#fbe7a1', '#bcc3cb', '#7f8790', '#1f242b'),
  // crypto (USD), trades 24/7
  BTC: coinBadge('₿', '#f7931a'),
  ETH: coinBadge('Ξ', '#627eea'),
  XRP: coinBadge('X', '#23292f'),
  BNB: coinBadge('B', '#f3ba2f'),
  TRX: coinBadge('T', '#eb0029'),
  DOGE: coinBadge('Ð', '#c2a633'),
  LTC: coinBadge('Ł', '#345d9d'),
  LINK: coinBadge('L', '#2a5ada'),
  DOT: coinBadge('●', '#e6007a'),
  NEAR: coinBadge('N', '#00c08b'),
  XLM: coinBadge('*', '#14b6e7'),
  AVAX: coinBadge('A', '#e84142'),
  UNI: coinBadge('U', '#ff007a'),
};

export const assetBadge = (code: string): Badge => BADGES[code] ?? { text: code.slice(0, 2), bg: '#2b3139', fg: '#eaecef', usd: false };

/** Readable short name for lists: "Gold", "Euro", "Japanese Yen". */
export const shortName = (code: string) => {
  const a = assetInfo(code);
  return a.group === 'Forex' ? a.name.replace('US Dollar / ', '') : a.name;
};
