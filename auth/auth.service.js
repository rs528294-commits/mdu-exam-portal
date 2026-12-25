import { auth } from "../config/firebase-config.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { readPath, safeKey } from "../services/rtdb.client.js";

const toLoginEmail = (username) => `${safeKey(username)}@mdu-portal.local`;

export async function loginCenter(username, password) {
  const uKey = safeKey(username);
  const cred = await signInWithEmailAndPassword(auth, toLoginEmail(uKey), password);
  const profile = await readPath(`users/${cred.user.uid}`);
  if (!profile) throw new Error("Center profile not found in Realtime Database.");
  return { uid: cred.user.uid, ...profile };
}

export const logoutCenter = () => signOut(auth);

export function watchAuth(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) return callback(null);
    const profile = await readPath(`users/${user.uid}`);
    callback(profile ? { uid: user.uid, ...profile } : null);
  });
}
