// ============================================================
// Firebase Client Storage SDK — Isolated Module
// Stage 5 — Batch 2A: Split out of src/lib/firebase.ts so
// customer storefront routes never bundle firebase/storage.
// ============================================================

import { getStorage, type FirebaseStorage } from "firebase/storage";
import { getFirebaseApp } from "@/lib/firebase";

let storage: FirebaseStorage;

export function getFirebaseStorage(): FirebaseStorage {
  if (!storage) {
    storage = getStorage(getFirebaseApp());
  }
  return storage;
}
