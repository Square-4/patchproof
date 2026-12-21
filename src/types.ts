export type Severity = 'fail' | 'warn' | 'pass';
export type CheckSource = 'nebius-lightning' | 'nebius-vl' | 'tavily' | 'local-probe' | 'offline-heuristic';

export interface DiffHunkFile {
  path: string;
  added: Array<{ line: number; text: string }>;
  removed: Array<{ line: number; text: string }>;
  isUiFile: boolean;
  isDocFile: boolean;
}

export interface ExtractedClaim {
  id: string;
  file: string;
  line: number;
  kind: 'url' | 'version' | 'pricing' | 'deadline' | 'program-status';
  text: string;
  url?: string;
  source: CheckSource;
}

export interface ClaimVerification {
  claimId: string;
  file: string;
  line: number;
  kind: ExtractedClaim['kind'];
  claim: string;
  status: Severity;
  httpStatus?: number;
  finalUrl?: string;
  reason: string;
  evidenceUrl?: string;
  evidenceSnippet?: string;
  source: CheckSource;
}

export interface ViewportProbe {
  viewport: 'desktop' | 'mobile';
  width: number;
  height: number;
  scrollWidth: number;
  innerWidth: number;
  horizontalOverflowPx: number;
  clippedElements: Array<{ tag: string; text: string; clipPx: number }>;
  brokenImages: string[];
  tinyTapTargets: number;
  screenshotPath?: string;
}

export interface VisualFinding {
  id: string;
  viewport: 'desktop' | 'mobile';
  status: Severity;
  rule: string;
  summary: string;
  detail: string;
  source: CheckSource;
}

export interface StageStatus {
  name: string;
  mode: 'live' | 'local' | 'offline-fallback' | 'dry-run' | 'skipped';
  modelOrEndpoint: string;
  detail: string;
}

export interface PatchReport {
  generatedAt: string;
  repo: string;
  prLabel: string;
  diffPath: string;
  overallStatus: Severity;
  shouldComment: boolean;
  filesChanged: number;
  addedLines: number;
  removedLines: number;
  stages: StageStatus[];
  visualFindings: VisualFinding[];
  claimFindings: ClaimVerification[];
  beforeProbes: ViewportProbe[];
  afterProbes: ViewportProbe[];
  screenshots: {
    desktopBefore?: string;
    desktopAfter?: string;
    mobileBefore?: string;
    mobileAfter?: string;
  };
  markdownComment: string;
}

export interface PatchProofConfig {
  nebiusApiKey?: string;
  nebiusBaseUrl: string;
  lightningModel: string;
  vlModel: string;
  tavilyApiKey?: string;
  composioApiKey?: string;
  composioEntityId: string;
  githubRepo?: string;
  prNumber?: number;
}
