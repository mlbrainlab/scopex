import { Router } from 'express';
import { z } from 'zod';
import Order from '../models/Order.js';
import Report from '../models/Report.js';
import Specimen from '../models/Specimen.js';
import { getSettings } from '../models/Settings.js';
import { requireAuth } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';

const query = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

// Milliseconds the zone is ahead of UTC at a moment.
function zoneOffset(at, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(at);
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - (at.getTime() - at.getMilliseconds());
}

// The moment a lab day (YYYY-MM-DD) starts in the lab's timezone.
export function dayStart(day, timeZone) {
    const [y, m, d] = day.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d);
    const first = guess - zoneOffset(new Date(guess), timeZone);
    return new Date(guess - zoneOffset(new Date(first), timeZone));
}

// YYYY-MM-DD in the lab's timezone.
export function isoLabDay(date, timeZone) {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export const addDays = (day, n) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

function median(numbers) {
    if (!numbers.length) return null;
    const s = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Dashboard numbers, counted on the server so they don't depend on how many
// rows a list returns. Days are lab days, in the lab's timezone. Records
// imported from an earlier system are left out: their volume and turnaround
// aren't this lab's work.
export function statsRouter() {
    const router = Router();

    router.get('/', requireAuth, validate(query, 'query'), async (req, res) => {
        const { timezone } = await getSettings();
        const to = req.valid.query.to ?? isoLabDay(new Date(), timezone);
        const from = req.valid.query.from ?? addDays(to, -29);
        const range = { $gte: dayStart(from, timezone), $lt: dayStart(addDays(to, 1), timezone) };

        const [ordersByDay, orderCount, released, awaitingReview, urgentOpen] = await Promise.all([
            Order.aggregate([
                { $match: { createdAt: range, status: { $ne: 'cancelled' }, source: { $ne: 'historical' } } },
                { $unwind: '$panels' },
                {
                    $group: {
                        _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } }, code: '$panels.code' },
                        name: { $last: '$panels.name' },
                        color: { $last: '$panels.color' },
                        count: { $sum: 1 },
                    },
                },
            ]),
            Order.countDocuments({ createdAt: range, status: { $ne: 'cancelled' }, source: { $ne: 'historical' } }),
            Report.find({ releasedAt: range, 'versions.source.kind': { $ne: 'historical' } }, { order: 1, 'panel.code': 1, releasedAt: 1 }).limit(20000).lean(),
            Report.countDocuments({ status: 'awaiting_review' }),
            Order.countDocuments({ priority: 'urgent', status: { $in: ['ordered', 'in_progress'] } }),
        ]);

        // Turnaround: specimen received → results first released.
        const specimens = await Specimen.find({ order: { $in: [...new Set(released.map((r) => String(r.order)))] } }, { order: 1, panelCodes: 1, receivedAt: 1 }).lean();
        const receivedAt = new Map();
        for (const s of specimens) for (const code of s.panelCodes) if (s.receivedAt) receivedAt.set(`${s.order}/${code}`, s.receivedAt);
        const minutes = released
            .map((r) => {
                const start = receivedAt.get(`${r.order}/${r.panel.code}`);
                return start ? (r.releasedAt - start) / 60_000 : null;
            })
            .filter((m) => m != null && m >= 0);

        await auditReq(req, { action: 'stats.read', entity: 'stats', details: { from, to } });
        res.json({
            from,
            to,
            timezone,
            ordersByDay: ordersByDay.map((g) => ({ day: g._id.day, code: g._id.code, name: g.name, color: g.color, count: g.count })),
            orders: orderCount,
            released: released.length,
            awaitingReview,
            urgentOpen,
            turnaround: { medianMinutes: median(minutes), count: minutes.length },
        });
    });

    return router;
}
