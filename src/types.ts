export type QueueState = "needs" | "review" | "answered";
export type ManualState = "open" | "resolved";

export interface InboxItem {
  id: string;
  commentId: string;
  authorName: string;
  authorHandle: string | null;
  authorAvatar: string | null;
  body: string;
  context: string;
  url: string | null;
  sourceTitle: string;
  sourceBody: string;
  sourceUrl: string | null;
  sourceCreatedAt?: string | null;
  createdAt: string;
  liked: boolean;
  status: QueueState;
  evidence: string;
  manualState: ManualState;
  accountId: string;
}

export interface AppData {
  account: { id: string; name: string; handle?: string | null; avatar?: string | null };
  items: InboxItem[];
  meta: { lastSync: string | null; cursorAt: string | null; coverage: { complete: boolean; message: string } | null };
}
