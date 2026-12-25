import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyCgz_Iiq_oYhBhZjHEh_nJJjByZlnS1A1w",
  authDomain: "mdu-exam.firebaseapp.com",
  databaseURL: "https://mdu-exam-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "mdu-exam",
  storageBucket: "mdu-exam.firebasestorage.app",
  messagingSenderId: "46133953001",
  appId: "1:46133953001:web:bb71e560b5def9e1694b78",
  measurementId: "G-2Y1WHYMXRF"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const rtdb = getDatabase(app);
