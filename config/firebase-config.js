import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyBFOiDed2sweHidxrZwEaFhk7o0Hjqa5Go",
  authDomain: "mdu-exam-portal.firebaseapp.com",
  databaseURL: "https://mdu-exam-portal-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "mdu-exam-portal",
  storageBucket: "mdu-exam-portal.firebasestorage.app",
  messagingSenderId: "254400684010",
  appId: "1:254400684010:web:c048b777ce2d1c0cc91c93",
  measurementId: "G-Q8TZNDGNCR"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const rtdb = getDatabase(app);
