"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth } from "@/lib/contexts/AuthContext";

export type AppLanguage = "en" | "hi";

const LANGUAGE_STORAGE_KEY = "gangaram_language";

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  return raw === "hi" ? "hi" : "en";
}

export interface LanguageCopy {
  accountSection: string;
  preferencesSection: string;
  supportSection: string;
  myOrders: string;
  deliveryAddresses: string;
  notifications: string;
  notificationSettings: string;
  languageLabel: string;
  appearanceLabel: string;
  uiExperienceLabel: string;
  helpSupport: string;
  privacyPolicy: string;
  termsConditions: string;
  refundPolicy: string;
  logoutLabel: string;
  languageValueLabel: string;
}

const EN_COPY: LanguageCopy = {
  accountSection: "ACCOUNT",
  preferencesSection: "PREFERENCES",
  supportSection: "SUPPORT & LEGAL",
  myOrders: "My Orders",
  deliveryAddresses: "Delivery Addresses",
  notifications: "Notifications",
  notificationSettings: "Notification Settings",
  languageLabel: "Language",
  appearanceLabel: "Appearance",
  uiExperienceLabel: "UI Experience",
  helpSupport: "Help & Support",
  privacyPolicy: "Privacy Policy",
  termsConditions: "Terms & Conditions",
  refundPolicy: "Cancellation & Refund Policy",
  logoutLabel: "Logout",
  languageValueLabel: "English",
};

const HI_COPY: LanguageCopy = {
  accountSection: "खाता (ACCOUNT)",
  preferencesSection: "पसंद (PREFERENCES)",
  supportSection: "सहायता व नीतियां",
  myOrders: "मेरे ऑर्डर",
  deliveryAddresses: "डिलीवरी पता",
  notifications: "सूचनाएं (Notifications)",
  notificationSettings: "सूचना सेटिंग्स",
  languageLabel: "भाषा (Language)",
  appearanceLabel: "थीम (Appearance)",
  uiExperienceLabel: "UI अनुभव",
  helpSupport: "सहायता केंद्र (Help)",
  privacyPolicy: "गोपनीयता नीति (Privacy)",
  termsConditions: "नियम एवं शर्तें (Terms)",
  refundPolicy: "कैंसिलेशन व रिफंड नीति",
  logoutLabel: "लॉगआउट करें",
  languageValueLabel: "हिन्दी",
};

export function getLanguageCopy(lang: AppLanguage): LanguageCopy {
  return lang === "hi" ? HI_COPY : EN_COPY;
}

interface LanguageContextType {
  language: AppLanguage;
  setLanguage: (next: AppLanguage) => Promise<void>;
  copy: LanguageCopy;
}

const FALLBACK_CONTEXT: LanguageContextType = {
  language: "en",
  setLanguage: async () => {},
  copy: EN_COPY,
};

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  // Initialize strictly to "en" for deterministic SSR + hydration, then sync post-mount.
  const [language, setLanguageState] = useState<AppLanguage>("en");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (stored === "en" || stored === "hi") {
        setLanguageState(stored);
        document.documentElement.lang = stored;
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    const loadRemoteLanguage = async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDoc(doc(db, "users", user.uid));
        if (cancelled || !snap.exists()) return;
        const remote = snap.data()?.language;
        if (remote === "en" || remote === "hi") {
          setLanguageState(remote);
          try {
            window.localStorage.setItem(LANGUAGE_STORAGE_KEY, remote);
            document.documentElement.lang = remote;
          } catch {
            // Non-fatal
          }
        }
      } catch {
        // Non-fatal fallback to localStorage
      }
    };
    void loadRemoteLanguage();
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  const setLanguage = useCallback(
    async (next: AppLanguage) => {
      const normalized = normalizeAppLanguage(next);
      setLanguageState(normalized);
      try {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
        document.documentElement.lang = normalized;
      } catch {
        // Ignore storage errors
      }
      if (user?.uid) {
        try {
          const db = getFirebaseFirestore();
          // Strictly write ONLY whitelisted 'language' field allowed by firestore.rules
          await setDoc(doc(db, "users", user.uid), { language: normalized }, { merge: true });
        } catch {
          // Keep optimistic local preference even if offline
        }
      }
    },
    [user?.uid]
  );

  return (
    <LanguageContext.Provider
      value={{
        language,
        setLanguage,
        copy: getLanguageCopy(language),
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextType {
  const ctx = useContext(LanguageContext);
  return ctx ?? FALLBACK_CONTEXT;
}
