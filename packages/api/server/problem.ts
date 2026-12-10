import type { NextFunction, Request, Response } from 'express';

// An expected refusal with an HTTP status and a stable code, thrown by the
// services and turned into a JSON answer by `handle`. Importers catch it and
// record the code and message against the row instead.
export class Problem extends Error {
    status: number;
    code: string;
    extra: Record<string, unknown> | undefined;

    constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

export const changed = () => new Problem(409, 'changed', 'Someone else changed these results. Reload to see the latest version.');

// Express 5 passes thrown errors on; answer our own problems here.
export const handle =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof Problem) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
            next(err);
        }
    };

// Who did something, as stored on records.
export interface Actor {
    id: string;
    name: string;
}
