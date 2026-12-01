import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
// The web config is public by design; protection comes from Auth, Firestore rules and backend checks.
const firebaseConfig = {
  apiKey: "AIzaSyAjUq9WIK10nu2q0C_b85P2kWwTkjmE6Xs",
  authDomain: "contract-7e47a.firebaseapp.com",
  projectId: "contract-7e47a",
  storageBucket: "contract-7e47a.firebasestorage.app",
  messagingSenderId: "514455587143",
  appId: "1:514455587143:web:c5fcf28c7c490638e76462",
  measurementId: "G-YJTTRLZYSG"
};
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, 'us-central1');
export const callFn = (name, data) => httpsCallable(functions, name, { timeout: 30000 })(data).then((r) => r.data);
export const WORKER_URL = (import.meta.env.VITE_WORKER_URL || '').replace(/\/$/, '');
