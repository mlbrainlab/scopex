import { Router } from 'express';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import multer from 'multer';
import Attachment from '../models/Attachment.js';
import { requireAuth, requireRole } from '../middleware/session.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { config } from '../config.js';

// RFC 6266 / 5987 filename for Content-Disposition, safe for any characters.
function disposition(filename) {
    const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function attachmentsRouter({ storage }) {
    const router = Router();
    const upload = multer({
        storage: multer.memoryStorage(),
        // Read filenames as UTF-8 (the default is Latin-1, which mangles "ü").
        defParamCharset: 'utf8',
        limits: { fileSize: config.storage.maxUploadMb * 1024 * 1024, files: 1 },
    });

    router.post('/', requireRole(...ROLES), upload.single('file'), async (req, res) => {
        if (!req.file) return res.status(400).json({ error: 'No file in the "file" field' });
        const { buffer, originalname, mimetype, size } = req.file;
        const key = await storage.put(buffer, { contentType: mimetype });
        const attachment = await Attachment.create({
            driver: storage.name,
            key,
            filename: originalname.slice(0, 255) || 'file',
            contentType: mimetype,
            size,
            sha256: createHash('sha256').update(buffer).digest('hex'),
            uploadedBy: req.user.id,
        });
        await auditReq(req, { action: 'attachment.upload', entity: 'attachment', entityId: attachment._id, details: { size } });
        res.status(201).json({ id: attachment._id, filename: attachment.filename, size });
    });

    router.get('/:id', requireAuth, async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Not found' });
        const attachment = await Attachment.findById(req.params.id).lean();
        if (!attachment || attachment.driver !== storage.name) return res.status(404).json({ error: 'Not found' });
        // A removed document stays in storage for admins only.
        if (attachment.removed?.at && req.user.role !== 'admin') return res.status(404).json({ error: 'Not found' });
        // An import's source file holds many patients' records: admins only.
        if (attachment.importBatch && req.user.role !== 'admin') return res.status(404).json({ error: 'Not found' });
        const stream = await storage.get(attachment.key);
        if (!stream) return res.status(404).json({ error: 'File is missing from storage' });

        await auditReq(req, { action: 'attachment.download', entity: 'attachment', entityId: attachment._id });
        // Always a download, never rendered in the page: uploaded HTML or SVG
        // can't run in the app's origin.
        res.set({
            'Content-Type': attachment.contentType || 'application/octet-stream',
            'Content-Disposition': disposition(attachment.filename),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
        });
        if (attachment.size) res.set('Content-Length', String(attachment.size));
        stream.on('error', (err) => res.destroy(err));
        stream.pipe(res);
    });

    return router;
}
