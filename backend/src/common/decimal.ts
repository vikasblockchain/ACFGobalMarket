/**
 * A price from Twelve Data as a plain decimal string, or undefined if it is not a positive-format
 * number. JSON numbers below 0.000001 arrive in exponent form ("4.02e-7"), which parseUnits rejects;
 * this expands them exactly, digit by digit (no floating-point rounding).
 */
export function plainDecimal(v: unknown): string | undefined {
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return s;
  const m = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(s);
  if (!m) return undefined;
  const digits = (m[1] + (m[2] ?? '')).replace(/^0+(?=\d)/, '');
  const lead = m[1].replace(/^0+(?=\d)/, '').length;
  const point = lead + Number(m[3]);
  if (point <= 0) return `0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + '0'.repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}
