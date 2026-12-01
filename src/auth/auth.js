import { auth, db } from '../config/firebase.js';
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  sendEmailVerification, sendPasswordResetEmail, updateProfile, onAuthStateChanged
} from 'firebase/auth';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';

const msg = (e) => ({
  'auth/email-already-in-use': 'That email is already registered.',
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/weak-password': 'Password must be at least 8 characters.',
  'auth/network-request-failed': 'Cannot reach the server. Check your connection.',
  'auth/too-many-requests': 'Too many attempts. Try again later.'
}[e.code] || 'Something went wrong. Please try again.');

export async function register({ name, email, password, country }) {
  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(user, { displayName: name });
    await setDoc(doc(db, 'users', user.uid), {
      displayName: name, email, country: country || '', createdAt: serverTimestamp()
    });
    await sendEmailVerification(user);
    return user;
  } catch (e) { throw new Error(msg(e)); }
}
export async function login(email, password) {
  try { return (await signInWithEmailAndPassword(auth, email, password)).user; }
  catch (e) { throw new Error(msg(e)); }
}
export async function resetPassword(email) {
  try { await sendPasswordResetEmail(auth, email); } catch (e) { throw new Error(msg(e)); }
}
export const resendVerification = () => sendEmailVerification(auth.currentUser);
export const logout = () => signOut(auth);
export const onUser = (cb) => onAuthStateChanged(auth, cb);
