import type { ProjectPlansStore } from './project-plans';

export const SEED_275 = 'seed-275-project-learning';
export const planSeedPath = (dataDir: string) => dataDir + '/seed/project-plans.json';

export interface SeedProjects {
  find(ref: string): { id: string; title: string; revision: number } | null;
  rename(id: string, title: string, revision: number): void;
  link(id: string, input: { kind: 'file' | 'url'; ref: string; title: string }, addedBy: string): void;
}

/** A new install starts with empty project and Learning plans. */
export function seedPlans(plans: ProjectPlansStore, _projects: SeedProjects, _learningRoot: string | null, _seedFile: string | null = null): { seeded: boolean } {
  if (!plans.migrated(SEED_275)) plans.markMigrated(SEED_275);
  return { seeded: false };
}
