import { setGlobalOptions } from 'firebase-functions/v2';
setGlobalOptions({ region: 'us-central1', maxInstances: 20 });
export * from './projects.js';
export * from './records.js';
export * from './agreements.js';
export * from './exports.js';
export * from './accounts.js';
export * from './backup.js';
