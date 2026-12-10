export type MorePageKind = 'note' | 'board' | 'link';

export interface MorePage {
  id: string;
  title: string;
  kind: MorePageKind;
  url: string | null;
  body: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface MorePagesResponse {
  pages: MorePage[];
}

export interface MorePageCreateInput {
  title: string;
  kind?: MorePageKind;
  url?: string | null;
  body?: string | null;
}

export interface MorePageUpdateInput {
  title?: string;
  kind?: MorePageKind;
  url?: string | null;
  body?: string | null;
}
