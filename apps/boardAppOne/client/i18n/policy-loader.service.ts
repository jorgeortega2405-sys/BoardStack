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

const POLICY_LOADERS: Record<string, Record<HelpSection, PolicyLoader>> = {
  es: {
    cookies: () => import('./policies/es/cookies.json') as Promise<{ default: PolicyDocument }>,
    faq: () => import('./policies/es/faq.json') as Promise<{ default: PolicyDocument }>,
    privacy: () => import('./policies/es/privacy.json') as Promise<{ default: PolicyDocument }>,
    refunds: () => import('./policies/es/refunds.json') as Promise<{ default: PolicyDocument }>,
    security: () => import('./policies/es/security.json') as Promise<{ default: PolicyDocument }>,
    terms: () => import('./policies/es/terms.json') as Promise<{ default: PolicyDocument }>,
  },
};

const policyCache = new Map<string, PolicyDocument>();

async function loadPolicyDocument(section: HelpSection, lang?: string): Promise<PolicyDocument> {
  const normalizedLang = (lang || DEFAULT_LANGUAGE).trim().toLowerCase();
  const resolvedLang = POLICY_LOADERS[normalizedLang] ? normalizedLang : DEFAULT_LANGUAGE;
  const cacheKey = `${resolvedLang}:${section}`;

  const cached = policyCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const loader = POLICY_LOADERS[resolvedLang]?.[section] || POLICY_LOADERS[DEFAULT_LANGUAGE][section];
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
