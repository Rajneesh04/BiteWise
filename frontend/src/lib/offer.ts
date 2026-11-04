import type { QuotaKind } from "./types";

/**
 * Paid top-ups we might sell later. v1 only asks whether people would pay (the `pay_interest`
 * event); nothing is charged. Prices in Indian rupees.
 */
export interface Offer {
  label: string;
  price_inr: number;
}

export const OFFERS: Record<QuotaKind, Offer> = {
  week: { label: "3 more weeks", price_inr: 99 },
  meal_swap: { label: "30 more swaps", price_inr: 49 },
  dish: { label: "20 more dishes", price_inr: 29 },
  substitution: { label: "20 more ingredient swaps", price_inr: 29 },
};

export const offerQuestion = (o: Offer) => `Would you pay ₹${o.price_inr} for ${o.label}?`;
