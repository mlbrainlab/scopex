import type { Types } from 'mongoose';
import Order from '../models/Order.js';
import Specimen from '../models/Specimen.js';
import Report from '../models/Report.js';

// The order's status follows its specimens and results:
// - completed once every test has released results, except tests whose
//   specimen was rejected (at least one test must be released);
// - in progress once any specimen has arrived;
// - ordered before that.
// A correction reopens a completed order until it is released again.
// Cancelled orders stay cancelled.
export async function refreshOrderStatus(orderId: Types.ObjectId | string) {
    const order = await Order.findById(orderId, { status: 1, panels: 1 }).lean();
    if (!order || order.status === 'cancelled') return;
    const [specimens, reports] = await Promise.all([
        Specimen.find({ order: orderId }, { status: 1, panelCodes: 1 }).lean(),
        Report.find({ order: orderId }, { 'panel.code': 1, status: 1 }).lean(),
    ]);
    const rejected = new Set<string | null | undefined>(specimens.filter((s) => s.status === 'rejected').flatMap((s) => s.panelCodes));
    const released = new Set(reports.filter((r) => r.status === 'released').map((r) => r.panel?.code));
    const open = order.panels.filter((p) => !rejected.has(p.code) && !released.has(p.code));
    let status = 'ordered';
    if (released.size && !open.length) status = 'completed';
    else if (specimens.some((s) => s.status === 'received')) status = 'in_progress';
    if (status !== order.status) await Order.updateOne({ _id: orderId, status: { $ne: 'cancelled' } }, { $set: { status } });
}
