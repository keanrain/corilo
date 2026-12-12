// Only the public rows are shared with the card. Contrasts and expected
// counts stay on the host, including when switching tasks in an older card.
export function sqlSample(...extras) {
  return Object.freeze([['小夏', 'paid'], ['小陈', 'paid'], ...extras].map(([customer_id, status], i) =>
    Object.freeze({ order_id: i + 1, customer_id, status })))
}

export const SQL_SAMPLES = Object.freeze({
  customers: sqlSample(['小夏', 'paid'], ['小林', 'cancelled']),
  orders: sqlSample([null, 'paid'], ['小林', 'cancelled']),
})
