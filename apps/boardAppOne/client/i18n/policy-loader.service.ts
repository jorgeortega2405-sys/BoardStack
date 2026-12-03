import { DEFAULT_LANGUAGE } from '../utils/languages.util.js';

type HelpSection = 'cookies' | 'faq' | 'privacy' | 'refunds' | 'security' | 'terms';

interface PolicyCallout {
  body: string;
  title: string;
  tone: 'info' | 'warning';
}

interface PolicyFaqItem {
  answer: string;
  id: string;
  question: string;
}

interface PolicyFaqGroup {
  id: string;
  items: PolicyFaqItem[];
  title: string;
}

interface PolicyTable {
  headers: string[];
  rows: string[][];
}

interface PolicySection {
  callout?: PolicyCallout;
  id: string;
  items?: string[];
  paragraphs?: string[];
  table?: PolicyTable;
  title: string;
}

interface PolicyDocument {
  badge: string;
  effectiveDate: string;
  faqGroups?: PolicyFaqGroup[];
  lastUpdated: string;
  sections: PolicySection[];
  subtitle: string;
  summary: string;
  title: string;
  version: string;
}

type PolicyLoader = () => Promise<{ default: PolicyDocument }>;

const POLICY_LOADERS: Record<string, Partial<Record<HelpSection, PolicyLoader>>> = {
  ar: {
    terms: () => import('./policies/ar/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  ca: {
    terms: () => import('./policies/ca/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  cs: {
    terms: () => import('./policies/cs/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  da: {
    terms: () => import('./policies/da/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  de: {
    terms: () => import('./policies/de/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  el: {
    terms: () => import('./policies/el/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  en: {
    terms: () => import('./policies/en/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  es: {
    cookies: () => import('./policies/es/cookies.json') as Promise<{ default: PolicyDocument }>,
    faq: () => import('./policies/es/faq.json') as Promise<{ default: PolicyDocument }>,
    privacy: () => import('./policies/es/privacy.json') as Promise<{ default: PolicyDocument }>,
    refunds: () => import('./policies/es/refunds.json') as Promise<{ default: PolicyDocument }>,
    security: () => import('./policies/es/security.json') as Promise<{ default: PolicyDocument }>,
    terms: () => import('./policies/es/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  eu: {
    terms: () => import('./policies/eu/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  fi: {
    terms: () => import('./policies/fi/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  fr: {
    terms: () => import('./policies/fr/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  gl: {
    terms: () => import('./policies/gl/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  hi: {
    terms: () => import('./policies/hi/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  id: {
    terms: () => import('./policies/id/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  it: {
    terms: () => import('./policies/it/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  ja: {
    terms: () => import('./policies/ja/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  ko: {
    terms: () => import('./policies/ko/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  nl: {
    terms: () => import('./policies/nl/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  pl: {
    terms: () => import('./policies/pl/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  pt: {
    terms: () => import('./policies/pt/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  ru: {
    terms: () => import('./policies/ru/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  sv: {
    terms: () => import('./policies/sv/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  tr: {
    terms: () => import('./policies/tr/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  uk: {
    terms: () => import('./policies/uk/terms.json') as Promise<{ default: PolicyDocument }>,
  },
  zh: {
    terms: () => import('./policies/zh/terms.json') as Promise<{ default: PolicyDocument }>,
  },
};

const policyCache = new Map<string, PolicyDocument>();

async function loadPolicyDocument(section: HelpSection, lang?: string): Promise<PolicyDocument> {
  const normalizedLang = (lang || DEFAULT_LANGUAGE).trim().toLowerCase();
  const hasLocalizedSection = Boolean(POLICY_LOADERS[normalizedLang]?.[section]);
  const resolvedLang = hasLocalizedSection ? normalizedLang : DEFAULT_LANGUAGE;
  const cacheKey = `${resolvedLang}:${section}`;

  const cached = policyCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const loader = POLICY_LOADERS[resolvedLang]?.[section] ?? POLICY_LOADERS[DEFAULT_LANGUAGE]?.[section];
  if (!loader) {
    throw new Error(`Missing policy loader for ${resolvedLang}:${section}`);
  }
  const mod = await loader();
  const doc = (mod && 'default' in mod ? mod.default : mod) as PolicyDocument;
  policyCache.set(cacheKey, doc);
  return doc;
}

export {
  loadPolicyDocument
};

export type {
  HelpSection,
  PolicyCallout,
  PolicyDocument,
  PolicyFaqGroup,
  PolicyFaqItem,
  PolicySection,
  PolicyTable
};
