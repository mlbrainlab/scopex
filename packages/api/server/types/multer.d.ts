// The parts of multer the TypeScript code uses (multer ships no types, and
// this saves a dependency).
declare module 'multer' {
    import type { RequestHandler } from 'express';

    interface Options {
        storage?: unknown;
        defParamCharset?: string;
        limits?: { fileSize?: number; files?: number; fields?: number };
    }
    interface Multer {
        single(field: string): RequestHandler;
    }
    interface MulterFactory {
        (options?: Options): Multer;
        memoryStorage(): unknown;
        MulterError: new (...args: unknown[]) => Error & { code: string };
    }
    const multer: MulterFactory;
    export default multer;
}

declare namespace Express {
    interface Request {
        file?: { buffer: Buffer; originalname: string; mimetype: string; size: number };
    }
}
