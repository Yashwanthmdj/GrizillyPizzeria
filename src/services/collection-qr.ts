import type { Order } from "./types";

/** Customer-facing collection QR: paid online + Ready + unused token only. */
export function isCollectionQrVisible(
  order: Pick<Order, "payment" | "paid" | "status" | "qrToken" | "qrUsed">,
): boolean {
  return (
    order.payment === "online" &&
    order.paid === true &&
    order.status === "Ready" &&
    Boolean(order.qrToken) &&
    order.qrUsed !== true
  );
}

/** Terminal collection — QR section must be removed entirely (not left disabled). */
export function isCollectionComplete(
  order: Pick<Order, "status" | "qrUsed">,
): boolean {
  return order.status === "Collected" || order.qrUsed === true;
}

/**
 * Customer ticket panel phase for the order detail page.
 * After collection, never show QR artwork or “QR on its way”.
 */
export type CollectionTicketPhase =
  | "show_qr"
  | "awaiting_payment"
  | "awaiting_ready"
  | "collected"
  | "counter"
  | "rejected";

export function collectionTicketPhase(
  order: Pick<Order, "payment" | "paid" | "status" | "qrToken" | "qrUsed">,
): CollectionTicketPhase {
  if (order.status === "Rejected") return "rejected";
  if (isCollectionComplete(order)) return "collected";
  if (isCollectionQrVisible(order)) return "show_qr";
  if (order.payment === "online" && !order.paid) return "awaiting_payment";
  if (order.payment === "online") return "awaiting_ready";
  return "counter";
}
