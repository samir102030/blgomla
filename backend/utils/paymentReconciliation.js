export function matchesPaymentAmount(orderTotal, paidMinorUnits, currency) {
  const amount = typeof paidMinorUnits === "string" && /^\d+$/.test(paidMinorUnits)
    ? Number(paidMinorUnits) : paidMinorUnits;
  return Number.isFinite(orderTotal) && orderTotal > 0 && Number.isSafeInteger(amount) &&
    amount === Math.round(orderTotal * 100) && typeof currency === "string" && currency.toLowerCase() === "egp";
}
