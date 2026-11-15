import "server-only";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  creditors,
  investors,
  partyDocuments,
  pengelola,
  users,
} from "@/db/schema";
import type { PartyDocument, PartyType } from "./types";

const PARTY_TABLE = { investor: investors, pengelola, creditor: creditors } as const;

/** Nama pihak dari DB — sumber nama folder Drive, tidak pernah dari klien. */
export async function resolvePartyName(
  outletId: string,
  partyType: PartyType,
  partyId: string,
): Promise<string | null> {
  const t = PARTY_TABLE[partyType];
  const [row] = await db
    .select({ fullName: t.fullName })
    .from(t)
    .where(and(eq(t.id, partyId), eq(t.outletId, outletId), isNull(t.deletedAt)))
    .limit(1);
  return row?.fullName ?? null;
}

const SELECT = {
  id: partyDocuments.id,
  partyType: partyDocuments.partyType,
  partyId: partyDocuments.partyId,
  docType: partyDocuments.docType,
  title: partyDocuments.title,
  fileName: partyDocuments.fileName,
  mimeType: partyDocuments.mimeType,
  sizeBytes: partyDocuments.sizeBytes,
  expiresAt: partyDocuments.expiresAt,
  notes: partyDocuments.notes,
  createdAt: partyDocuments.createdAt,
  uploaderName: users.name,
};

type DocRow = Omit<PartyDocument, "createdAt"> & { createdAt: Date };

function toDoc(r: DocRow): PartyDocument {
  return { ...r, createdAt: r.createdAt.toISOString() };
}

export async function fetchPartyDocuments(
  outletId: string,
  partyType: PartyType,
  partyId: string,
): Promise<PartyDocument[]> {
  const rows = await db
    .select(SELECT)
    .from(partyDocuments)
    .leftJoin(users, eq(users.id, partyDocuments.createdBy))
    .where(
      and(
        eq(partyDocuments.outletId, outletId),
        eq(partyDocuments.partyType, partyType),
        eq(partyDocuments.partyId, partyId),
        isNull(partyDocuments.deletedAt),
      ),
    )
    .orderBy(desc(partyDocuments.createdAt));
  return rows.map(toDoc);
}

export async function fetchPartyDocumentById(
  outletId: string,
  id: string,
): Promise<(PartyDocument & { driveFileId: string }) | null> {
  const [row] = await db
    .select({ ...SELECT, driveFileId: partyDocuments.driveFileId })
    .from(partyDocuments)
    .leftJoin(users, eq(users.id, partyDocuments.createdBy))
    .where(
      and(
        eq(partyDocuments.id, id),
        eq(partyDocuments.outletId, outletId),
        isNull(partyDocuments.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { driveFileId, ...rest } = row;
  return { ...toDoc(rest), driveFileId };
}

/** Jumlah dokumen per pihak — badge di tombol "Dokumen" tiap baris. */
export async function fetchPartyDocumentCounts(
  outletId: string,
  partyType: PartyType,
): Promise<Record<string, number>> {
  const rows = await db
    .select({ partyId: partyDocuments.partyId, n: sql<number>`count(*)::int` })
    .from(partyDocuments)
    .where(
      and(
        eq(partyDocuments.outletId, outletId),
        eq(partyDocuments.partyType, partyType),
        isNull(partyDocuments.deletedAt),
      ),
    )
    .groupBy(partyDocuments.partyId);
  return Object.fromEntries(rows.map((r) => [r.partyId, Number(r.n)]));
}

export async function fetchActiveOwnerEmails(outletId: string): Promise<string[]> {
  const rows = await db
    .select({ email: users.email })
    .from(users)
    .where(
      and(
        eq(users.outletId, outletId),
        eq(users.role, "owner"),
        eq(users.status, "active"),
        isNull(users.deletedAt),
      ),
    );
  return rows.map((r) => r.email).filter((e): e is string => Boolean(e));
}
