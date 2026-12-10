// The demo accounts (see demo.js). Kept apart so modules that only need the
// list don't load the auth setup.
export const DEMO_PASSWORD = 'scopex-demo-password';
export const DEMO_ACCOUNTS = [
    { email: 'admin@demo.test', name: 'Demo Admin', role: 'admin' },
    { email: 'tech@demo.test', name: 'Demo Technician', role: 'technician' },
    { email: 'verifier@demo.test', name: 'Demo Verifier', role: 'verifier' },
];
