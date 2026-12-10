export interface Bookmark {
  id: string
  url: string
  title: string
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
}

export interface BookmarkDraft {
  url: string
  title: string
}
