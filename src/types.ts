export interface Bookmark {
  id: string
  url: string
  title: string
  group: string
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
}

export interface BookmarkDraft {
  url: string
  title: string
  group: string
}

export interface BookmarkGroup {
  name: string
  count: number
}
