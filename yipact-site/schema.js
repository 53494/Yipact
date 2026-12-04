import { sqliteTable, text, integer, uniqueIndex, index, primaryKey } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  client: text().primaryKey(), language: text().notNull().default("zh"), provider: text()
});
export const rooms = sqliteTable("rooms", { code: text().primaryKey(), title: text().notNull() });
const room = () => text().references(() => rooms.code, {onDelete:"cascade"});
export const members = sqliteTable("members", {
  client: text().primaryKey(), code: room().notNull(), role: text().notNull(),
  joined: text().notNull(), seen: integer().notNull(),
  memo_content: text().notNull().default(""), memo_revision: integer().notNull().default(0), memo_updated: text()
}, t => [uniqueIndex("room_role").on(t.code, t.role)]);
export const docs = sqliteTable("docs", {
  id: text().primaryKey(), owner: text().notNull(), code: room(), info: text().notNull()
}, t => [index("room_docs").on(t.code)]);
export const pages = sqliteTable("pages", {
  doc: text().notNull().references(() => docs.id, {onDelete:"cascade"}), page: integer().notNull(), content: text().notNull()
}, t => [primaryKey({columns:[t.doc,t.page]})]);
export const documentAssets = sqliteTable("document_assets", {
  doc: text().notNull().references(() => docs.id, {onDelete:"cascade"}),
  kind: text().notNull(), part: integer().notNull(), content: text().notNull()
}, t => [primaryKey({columns:[t.doc,t.kind,t.part]})]);
export const messages = sqliteTable("messages", {
  id: text().primaryKey(), code: room().notNull(), req: text().notNull(), sender: text().notNull(),
  source: text().notNull(), target: text(), original: text().notNull(), created: text().notNull(),
  status: text().notNull(), segments: text(), insights: text(), error: text(), lease: integer().notNull().default(0)
}, t => [uniqueIndex("request_once").on(t.code,t.sender,t.req),index("room_messages").on(t.code)]);
export const sides = sqliteTable("sides", {
  id: text().primaryKey(), code: room().notNull(), owner: text().notNull(), conversation: text().notNull(), revision: integer().notNull().default(0)
});

export const feedback = sqliteTable("feedback", {
  id: text().primaryKey(), created_at: text().notNull(), client_id: text().notNull(),
  content: text().notNull(), email: text().notNull(), meta: text().notNull()
});

