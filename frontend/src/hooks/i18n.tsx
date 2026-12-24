/** Bilingual English + Tamil localization context (HRMS SRS §8, WCAG 2.2 AA). */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type UiLang = 'en' | 'ta';

const DICT: Record<UiLang, Record<string, string>> = {
  en: {
    'nav.orgChart': 'Org Chart & Districts',
    'nav.governance': 'Policy & Access Governance',
    'nav.aiAssistant': 'HRMS AI Assistant',
    'nav.expenses': 'Expenses (FMS Boundary)',
    'gov.title': 'Access Governance & Policy Tester',
    'gov.desc': 'HR-SCR-14 · Evaluate 6-step RBAC + ABAC policy decisions and inspect sensitivity classes.',
    'ai.title': 'HRMS AI Assistant',
    'ai.desc': 'HR-SCR-15 · Zero-trust AI assistant enforced identically by the central PDP.',
    'org.title': 'Organisation Chart & District Offices',
    'org.desc': 'HR-SCR-03 · Solid operational lines, dotted functional lines, and district coverage.',
    'fms.title': 'Expenses & Branch Finance (BTP FMS Boundary)',
    'fms.desc': 'HR-SCR-12 / FMS-SCR-09 · Expense claims live in BTP FMS; HRMS supplies projections only.',
    'crms.title': 'CRMS Logins, Personas & Franchises',
    'crms.desc': 'HR-SCR-15 & HR-SCR-02 · Manage CRMS persona grants and franchise territory agreements.',
    'rep.execTitle': 'Executive Summary & Audited Exports (HR-SCR-16)',
    'rep.execDesc': 'Role-scoped rollups (<= 366 days, consolidated group size >= 5) & purpose-logged exports.',
  },
  ta: {
    'nav.orgChart': 'நிறுவன வரைபடம் & மாவட்டங்கள்',
    'nav.governance': 'அணுகல் கொள்கை & சோதனை',
    'nav.aiAssistant': 'HRMS செயற்கை நுண்ணறிவு உதவியாளர்',
    'nav.expenses': 'செலவுகள் (FMS எல்லை)',
    'gov.title': 'அணுகல் நிர்வாகம் & கொள்கை சோதனையாளர்',
    'gov.desc': 'HR-SCR-14 · 6-படி RBAC + ABAC கொள்கை முடிவுகள் மற்றும் உணர்திறன் வகுப்புகள்.',
    'ai.title': 'HRMS செயற்கை நுண்ணறிவு உதவியாளர்',
    'ai.desc': 'HR-SCR-15 · மைய PDP மூலம் பாதுகாக்கப்படும் நம்பகமான AI உதவியாளர்.',
    'org.title': 'நிறுவன வரைபடம் & மாவட்ட அலுவலகங்கள்',
    'org.desc': 'HR-SCR-03 · நேரடி மற்றும் செயல்பாட்டு அறிக்கை கோடுகள் மற்றும் மாவட்ட ஒதுக்கீடு.',
    'fms.title': 'செலவுகள் & கிளை நிதி (BTP FMS எல்லை)',
    'fms.desc': 'HR-SCR-12 / FMS-SCR-09 · செலவு கோரிக்கைகள் BTP FMS-இல் இயங்கும்; HRMS தரவு இணைப்பு மட்டும்.',
    'crms.title': 'CRMS உள்நுழைவு & உரிம ஒப்பந்தங்கள்',
    'crms.desc': 'HR-SCR-15 & HR-SCR-02 · CRMS பயனர் உரிமைகள் மற்றும் கிளை ஒப்பந்த மேலாண்மை.',
    'rep.execTitle': 'செயலாக்க சுருக்கம் & தணிக்கை ஏற்றுமதி (HR-SCR-16)',
    'rep.execDesc': 'பங்கு-அடிப்படையிலான அளவீடுகள் (<= 366 நாட்கள், குழு >= 5) மற்றும் நோக்க-பதிவு ஏற்றுமதி.',
  },
};

interface I18nCtxValue {
  lang: UiLang;
  setLang: (next: UiLang) => void;
  t: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nCtxValue>({
  lang: 'en',
  setLang: () => undefined,
  t: (key, fallback) => fallback || key,
});

function resolveInitialLang(): UiLang {
  try {
    const saved = localStorage.getItem('hrms-lang');
    if (saved === 'en' || saved === 'ta') return saved;
  } catch {
    // Preference storage is optional.
  }
  return 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<UiLang>(resolveInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem('hrms-lang', lang);
    } catch {
      // Preference storage is optional.
    }
  }, [lang]);

  const t = (key: string, fallback?: string) => DICT[lang][key] ?? DICT.en[key] ?? fallback ?? key;

  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
