/**
 * How many decimals Stripe counts a currency with, or null for one we do not sell in. From
 * https://docs.stripe.com/currencies and not from `Intl`, which goes by what people use: it gives
 * rupiah none, and prices would be a hundredth of what they should be.
 */
const NONE = "bif clp djf gnf jpy kmf krw mga pyg rwf vnd vuv xaf xof xpf".split(" ");
/** Three decimals, or rules of their own. */
const REFUSED = "bhd iqd jod kwd lyd omr tnd huf isk twd ugx".split(" ");

export const decimals = (currency: string): 0 | 2 | null =>
  REFUSED.includes(currency) ? null : NONE.includes(currency) ? 0 : 2;
