/** Run-receipt record for a SKILL.md injected into a Board prose job (#611). */
export interface SkillReceipt {
  skill: string;
  loaded: boolean;
  status: 'loaded' | 'skill not loaded' | 'skill-too-long';
  sha256: string | null;
  path: string | null;
}
