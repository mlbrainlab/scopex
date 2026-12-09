import { ZodError } from 'zod';
import multer from 'multer';
import { logger } from '../logger.js';

// Validate req.body (or another part) against a zod schema.
export function validate(schema, part = 'body') {
    return (req, _res, next) => {
        const result = schema.safeParse(req[part]);
        if (!result.success) return next(result.error);
        req.valid = { ...req.valid, [part]: result.data };
        next();
    };
}

export function notFound(_req, res) {
    res.status(404).json({ error: 'Not found' });
}

// Never send stack traces or internal messages to the client.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
    if (err instanceof ZodError) {
        return res.status(400).json({
            error: 'Invalid request',
            issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
    }
    if (err instanceof multer.MulterError) {
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        return res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : 'Invalid upload' });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err?.code === 11000) return res.status(409).json({ error: 'Already exists', fields: Object.keys(err.keyPattern ?? {}) });

    logger.error({ err: { message: err?.message, name: err?.name, stack: err?.stack }, path: req.path, userId: req.user?.id }, 'unhandled error');
    res.status(500).json({ error: 'Something went wrong' });
}
