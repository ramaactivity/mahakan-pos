import {
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { outlets } from "./outlets";
import { users } from "./users";

/**
 * Sesi AE-264 — dokumen kontrak & identitas per investor / pengelola /
 * kreditur (PDF kontrak, foto KTP, NPWP, bukti transfer).
 *
 * File disimpan PRIVAT di Google Drive (folder "KONTRAK & DOKUMEN MAHAKAN"
 * di luar folder MAHAKAN COFFEE supaya tidak mewarisi link publik). Baris ini
 * hanya metadata + Drive file ID; aplikasi menyajikan file lewat route
 * server ber-RBAC owner, bukan link publik.
 *
 * party_id sengaja tanpa FK: satu tabel melayani tiga tabel induk; validasi
 * party_type + party_id dilakukan di server saat upload.
 */
export const partyDocuments = pgTable(
  "party_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    partyType: text("party_type", {
      enum: ["investor", "pengelola", "creditor"],
    }).notNull(),
    partyId: uuid("party_id").notNull(),
    docType: text("doc_type", {
      enum: ["kontrak", "ktp", "npwp", "bukti_transfer", "lainnya"],
    }).notNull(),
    title: text("title").notNull(),
    driveFileId: text("drive_file_id").notNull(),
    driveFolderId: text("drive_folder_id"),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** Opsional — kontrak yang punya masa berlaku. */
    expiresAt: date("expires_at"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedBy: uuid("updated_by").references(() => users.id),
    deletedBy: uuid("deleted_by").references(() => users.id),
  },
  (t) => [
    index("idx_party_documents_party").on(t.outletId, t.partyType, t.partyId),
  ],
);
