import type { ArtifactAddition } from './artifacts';

export interface WorkNotesDay {
  date: string;
  note: {
    id: string; title: string; summary: string; revision: string;
    registeredAt: string; readAt: string | null;
  } | null;
  additions: WorkNotesAddition[];
}

export interface WorkNotesAddition {
  artifactId: string; artifactTitle: string; conceptIds: string[]; courseId: string | null;
  addition: ArtifactAddition;
}
