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
    'set.title': 'Settings',
    'set.desc': 'HR-SCR-01 & HR-SCR-02 · Configure legal companies, Head Office/branches, departments, positions, and Board composition.',
    'audit.title': 'Audit & Policy Decision Trail',
    'audit.desc': 'HR-FR-046 & HR-FR-053 · Immutable PDP evaluation history and purpose-logged restricted record access.',
    'notif.title': 'Notifications',
    'notif.markAllRead': 'Mark all as read',
    'notif.empty': 'You are all caught up. No notifications yet.',
    'notif.viewAll': 'View All Notifications',
    'me.title': 'My workspace',
    'me.profile': 'My profile',
    'me.contacts': 'Personal & emergency contacts',
    'me.changeRequests': 'Profile change requests',
    'me.leaveBalances': 'Leave balances',
    'me.addContact': 'Add contact',
    'me.requestChange': 'Request change',
    'me.noEmployeeTitle': 'No employee profile is linked to this account.',
    'me.noEmployeeDesc': 'Self-service records apply to employee-linked accounts. Use HR Admin modules or SSO settings to inspect employee records.',
    'emp.title': 'Employees',
    'emp.desc': 'HR-SCR-04 · Master employee directory, assignments, and profile change approvals.',
    'prof.title': 'Employee Profiles',
    'prof.desc': 'HR-SCR-04 · Select an employee to inspect assignments, statutory IDs, and documents.',
    'prof.singleTitle': 'Employee Profile',
    'prof.singleDesc': 'HR-SCR-04 · Assignments, masked statutory identifiers, and sensitivity-classified documents.',
    'loc.title': 'Work locations & field force',
    'loc.desc': 'HR-SCR-03 / H12 · District office mappings, field officer availability, base coordinates, and franchise staff.',
    'acct.title': 'Shared Core Access & CRMS Boundary',
    'acct.desc': 'User credentials and global roles are managed by BTP Shared Core; HRMS manages CRMS persona grants and quarterly recertifications.',
    'plan.title': 'Workforce planning',
    'plan.desc': 'HR-SCR-06 · Departmental position capacity vs. active hiring requisitions.',
    'rec.title': 'Recruitment',
    'rec.desc': 'HR-SCR-06 · Requisitions, candidates, structured interviews, and pre-joining offers.',
    'int.title': 'Interviews',
    'int.desc': 'HR-SCR-06 · Assigned technical and HR interview rounds.',
    'ob.title': 'Onboarding & Probation',
    'ob.desc': 'HR-SCR-07 · Joiner checklists, evidence verification, Shared Core activation, and probation reviews.',
    'ob.selfTitle': 'Joining Checklist',
    'ob.selfDesc': 'HR-SCR-07 · Complete your onboarding tasks and upload supporting evidence.',
    'off.title': 'Offboarding & Lifecycles',
    'off.desc': 'HR-SCR-08 · Separations, <= 1h LEAVER revocation, F&F status, and effective-dated mover events.',
    'att.title': 'Attendance',
    'att.desc': 'HR-SCR-09 · Consented web/GPS punches, exceptions review, regularisations, and shift cut-offs.',
    'lv.title': 'Leave',
    'lv.desc': 'HR-SCR-10 · Ledger balances, leave approvals, and purpose-audited medical certificates.',
    'pay.title': 'Payroll',
    'pay.desc': 'HR-SCR-11 · Attendance-locked payroll runs, dual-control finalisation, payslips, and FMS handoffs.',
    'stat.title': 'Statutory compliance',
    'stat.desc': 'HR-FR-032 · Adviser-reviewed PF, ESI, PT, TDS, and LWF statutory rules & return exports.',
    'comp.title': 'Compensation & benefits',
    'comp.desc': 'HR-FSD-023 · Salary components, effective-dated structures, CTC assignments, and Indian statutory preview.',
    'perf.title': 'Performance',
    'perf.desc': 'HR-SCR-13 · KPI targets, mandatory SOP acknowledgements, 100%-weighted goals, and dual-reporting reviews.',
    'app.title': 'Approvals',
    'app.desc': 'Unified FastAPI approvals for leave, regularisations, profile changes, requisitions, lifecycle moves & governance.',
    'dash.title': 'Dashboard',
    'team.title': 'Team Reports & Schedule',
    'help.title': 'Help & acceptance tests',
    'tasks.title': 'Tasks & Checklists',
    'workReports.title': 'Work Progress',
    'cases.title': 'Helpdesk & Cases',
    'assets.title': 'Assets & Exit Clearance',
    'learning.title': 'Learning & Mandatory SOPs',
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
    'set.title': 'அமைப்புகள்',
    'set.desc': 'HR-SCR-01 & HR-SCR-02 · நிறுவனங்கள், கிளைகள், துறைகள், பதவிகள் மற்றும் இயக்குநர் குழு அமைப்பு.',
    'audit.title': 'தணிக்கை & கொள்கை முடிவுப் பதிவு',
    'audit.desc': 'HR-FR-046 & HR-FR-053 · மாற்ற முடியாத கொள்கை மதிப்பீட்டு வரலாறு மற்றும் கட்டுப்படுத்தப்பட்ட அணுகல் பதிவுகள்.',
    'notif.title': 'அறிவிப்புகள்',
    'notif.markAllRead': 'அனைத்தையும் படித்ததாக குறி',
    'notif.empty': 'புதிய அறிவிப்புகள் எதுவும் இல்லை.',
    'notif.viewAll': 'அனைத்து அறிவிப்புகளையும் காண்க',
    'me.title': 'என் பணியிடம்',
    'me.profile': 'என் சுயவிவரம்',
    'me.contacts': 'தனிப்பட்ட & அவசர தொடர்புகள்',
    'me.changeRequests': 'சுயவிவர மாற்ற கோரிக்கைகள்',
    'me.leaveBalances': 'விடுப்பு இருப்பு',
    'me.addContact': 'தொடர்பு சேர்',
    'me.requestChange': 'மாற்றம் கோரு',
    'me.noEmployeeTitle': 'இந்த கணக்குடன் பணியாளர் சுயவிவரம் இணைக்கப்படவில்லை.',
    'me.noEmployeeDesc': 'சுய-சேவை தரவுகள் பணியாளர் கணக்குகளுக்கு மட்டுமே பொருந்தும்.',
    'emp.title': 'பணியாளர்கள்',
    'emp.desc': 'HR-SCR-04 · முதன்மை பணியாளர் பட்டியல், பணி ஒதுக்கீடுகள் மற்றும் சுயவிவர மாற்ற அனுமதிகள்.',
    'prof.title': 'பணியாளர் சுயவிவரங்கள்',
    'prof.desc': 'HR-SCR-04 · பணி ஒதுக்கீடுகள், அடையாளங்கள் மற்றும் ஆவணங்களைப் பார்க்க பணியாளரைத் தேர்ந்தெடுக்கவும்.',
    'prof.singleTitle': 'பணியாளர் சுயவிவரம்',
    'prof.singleDesc': 'HR-SCR-04 · பணி ஒதுக்கீடுகள், மறைக்கப்பட்ட சட்ட எண்கள் மற்றும் பாதுகாக்கப்பட்ட ஆவணங்கள்.',
    'loc.title': 'பணி இடங்கள் & களப் பணியாளர்கள்',
    'loc.desc': 'HR-SCR-03 / H12 · மாவட்ட அலுவலக இணைப்புகள், களப் பணியாளர்கள் நிலை, அடிப்படை GPS மற்றும் உரிம பணியாளர்கள்.',
    'acct.title': 'பகிரப்பட்ட அணுகல் & CRMS எல்லை',
    'acct.desc': 'பயனர் உள்நுழைவு BTP Shared Core மூலம் நிர்வகிக்கப்படுகிறது; HRMS CRMS உரிமைகளையும் மறுஆய்வுகளையும் நிர்வகிக்கிறது.',
    'plan.title': 'பணியாளர் திட்டமிடல்',
    'plan.desc': 'HR-SCR-06 · துறைப் பதவித் திறன் மற்றும் திறந்த ஆட்சேர்ப்பு கோரிக்கைகள்.',
    'rec.title': 'ஆட்சேர்ப்பு',
    'rec.desc': 'HR-SCR-06 · கோரிக்கைகள், விண்ணப்பதாரர்கள், நேர்காணல்கள் மற்றும் பணி வாய்ப்புகள்.',
    'int.title': 'நேர்காணல்கள்',
    'int.desc': 'HR-SCR-06 · ஒதுக்கப்பட்ட தொழில்நுட்ப மற்றும் HR நேர்காணல்கள்.',
    'ob.title': 'பணியமர்த்தல் & தகுதிகாண் காலம்',
    'ob.desc': 'HR-SCR-07 · இணைபவர் சரிபார்ப்புப் பட்டியல், ஆவண சரிபார்ப்பு மற்றும் தகுதிகாண் ஆய்வு.',
    'ob.selfTitle': 'பணியில் இணையும் பட்டியல்',
    'ob.selfDesc': 'HR-SCR-07 · உங்கள் பணியமர்த்தல் பணிகளை முடித்து ஆதார ஆவணங்களைப் பதிவேற்றவும்.',
    'off.title': 'பணி விலகல் & வாழ்க்கைச்சுழற்சி',
    'off.desc': 'HR-SCR-08 · பணி விலகல்கள், <= 1 மணி நேர அணுகல் நீக்கம், இறுதித் தீர்வு மற்றும் இடமாற்ற நிகழ்வுகள்.',
    'att.title': 'வருகைப்பதிவு',
    'att.desc': 'HR-SCR-09 · அனுமதியுடன் GPS வருகை, விலக்கு ஆய்வு, முறைப்படுத்தல் மற்றும் நேர அட்டவணைகள்.',
    'lv.title': 'விடுப்பு',
    'lv.desc': 'HR-SCR-10 · விடுப்பு இருப்புப் பதிவேடு, ஒப்புதல்கள் மற்றும் மருத்துவ ஆவண தணிக்கை.',
    'pay.title': 'சம்பளப் பட்டியல்',
    'pay.desc': 'HR-SCR-11 · பூட்டப்பட்ட வருகையுடன் சம்பள கணக்கீடு, இறுதி ஒப்புதல், சம்பளச் சீட்டு மற்றும் FMS இணைப்பு.',
    'stat.title': 'சட்டப்பூர்வ இணக்கம்',
    'stat.desc': 'HR-FR-032 · ஆலோசகர் சரிபார்த்த PF, ESI, PT, TDS மற்றும் LWF விதிகள் & அறிக்கைகள்.',
    'comp.title': 'ஊதியம் & சலுகைகள்',
    'comp.desc': 'HR-FSD-023 · சம்பளக் கூறுகள், ஊதிய அமைப்புகள், CTC ஒதுக்கீடு மற்றும் மாதாந்திர கணிப்பு.',
    'perf.title': 'செயல்திறன் மேலாண்மை',
    'perf.desc': 'HR-SCR-13 · KPI இலக்குகள், SOP ஒப்புதல்கள், 100% எடை இலக்குகள் மற்றும் மதிப்பாய்வுகள்.',
    'app.title': 'ஒப்புதல்கள்',
    'app.desc': 'விடுப்பு, வருகை முறைப்படுத்தல், சுயவிவர மாற்றங்கள், ஆட்சேர்ப்பு மற்றும் நிர்வாக ஒப்புதல்கள்.',
    'dash.title': 'முகப்பு பலகை',
    'team.title': 'குழு அறிக்கைகள் & அட்டவணை',
    'help.title': 'உதவி & சோதனைகள்',
    'tasks.title': 'பணிகள் & சரிபார்ப்புப் பட்டியல்கள்',
    'workReports.title': 'வேலை முன்னேற்றம்',
    'cases.title': 'உதவி மையம் & வழக்குகள்',
    'assets.title': 'சொத்துகள் & பணி விலகல் அனுமதி',
    'learning.title': 'கற்றல் & கட்டாய SOPs',
  },
};

interface I18nCtxValue {
  readonly lang: UiLang;
  readonly setLang: (next: UiLang) => void;
  readonly t: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nCtxValue>({
  lang: 'en',
  setLang: () => undefined,
  t: (key, fallback) => fallback ?? key,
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

export function I18nProvider({ children }: { readonly children: ReactNode }) {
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

export function useI18n(): I18nCtxValue {
  return useContext(I18nContext);
}
