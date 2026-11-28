import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { auth, db, hasVerifiedFirebaseUser } from './firebase';

export const SEQUENCES_COLLECTION = 'sequences';

export function getIndianFyDashed(date = new Date()): string {
  const istOffsetMs = 330 * 60_000;
  const ist = new Date(date.getTime() + istOffsetMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String(startYear + 1).slice(-2);
  return `${startYear}-${endShort}`;
}

export function getIndianFyCompact(date = new Date()): string {
  const dashed = getIndianFyDashed(date);
  const [startYear, endShort] = dashed.split('-');
  return `${startYear.slice(-2)}${endShort}`;
}

function parseMaxSuffixFromCollectionIds(ids: string[], prefix: string): number {
  let maxSeq = 0;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const suffix = id.slice(prefix.length);
    if (/^\d+$/.test(suffix)) {
      maxSeq = Math.max(maxSeq, Number(suffix));
    }
  }
  return maxSeq;
}

/**
 * Atomically allocates the next strictly sequential document ID using a Firestore transaction
 * on `sequences/{seqKey}` (monotonically increasing, compliant with firestore.rules).
 * Also verifies against `targetCollection` so a cold-started server or stale client never
 * collides with or skips an existing record ID.
 */
export async function allocateNextSequentialIdInFirestore(params: {
  seqKey: string;
  targetCollection: string;
  formatId: (seqNum: number) => string;
  minFloor?: number;
  maxScanPrefix?: string;
}): Promise<{ id: string; seqNumber: number }> {
  const minFloor = Math.max(0, Math.floor(params.minFloor ?? 0));
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) {
    const seqNumber = minFloor + 1;
    return { id: params.formatId(seqNumber), seqNumber };
  }

  const uid = auth.currentUser.uid;
  const seqRef = doc(db, SEQUENCES_COLLECTION, params.seqKey);

  // Discover existing collection floor on create/init so we never collide after cold start
  let observedCollectionMax = minFloor;
  if (params.maxScanPrefix) {
    try {
      const snap = await getDocsFromServer(collection(db, params.targetCollection));
      const docIds = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return String(data.customerId || data.serviceId || data.serviceCode || data.applicationNo || d.id || '').trim();
      });
      observedCollectionMax = Math.max(
        observedCollectionMax,
        parseMaxSuffixFromCollectionIds(docIds, params.maxScanPrefix)
      );
    } catch {
      // Fall back cleanly to sequence doc floor if list is unavailable for role
    }
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const seqNumber = await runTransaction(db, async (tx) => {
      const seqSnap = await tx.get(seqRef);
      if (!seqSnap.exists()) {
        const nextVal = Math.max(1, observedCollectionMax + 1);
        tx.set(seqRef, {
          seqKey: params.seqKey,
          currentValue: nextVal,
          updatedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return nextVal;
      }

      const data = seqSnap.data() as Record<string, unknown>;
      const existingVal = Math.max(
        0,
        Math.floor(typeof data.currentValue === 'number' ? data.currentValue : 0)
      );
      const nextVal = existingVal + 1;
      tx.update(seqRef, {
        currentValue: nextVal,
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      return nextVal;
    });

    const candidateId = params.formatId(seqNumber);
    try {
      const targetSnap = await getDocFromServer(doc(db, params.targetCollection, candidateId));
      if (!targetSnap.exists() && seqNumber > observedCollectionMax) {
        return { id: candidateId, seqNumber };
      }
      // If a record with candidateId already existed in targetCollection, the counter was bumped +1 cleanly.
      // Loop continues to increment safely (+1 per transaction, valid for all roles including STAFF).
    } catch {
      return { id: candidateId, seqNumber };
    }
  }

  throw new Error(
    `Unable to allocate unique sequential ID for ${params.seqKey} after atomic retries.`
  );
}

/**
 * Ensures the sequential counter document in `sequences/{seqKey}` is at least `floorValue`
 * and never moves backward.
 */
export async function bumpSequenceFloorInFirestore(
  seqKey: string,
  floorValue: number
): Promise<void> {
  const cleanFloor = Math.max(0, Math.floor(floorValue));
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser || cleanFloor <= 0) return;
  const uid = auth.currentUser.uid;
  const seqRef = doc(db, SEQUENCES_COLLECTION, seqKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(seqRef);
      if (!snap.exists()) {
        tx.set(seqRef, {
          seqKey,
          currentValue: cleanFloor,
          updatedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return;
      }
      const data = snap.data() as Record<string, unknown>;
      const cur = Math.max(
        0,
        Math.floor(typeof data.currentValue === 'number' ? data.currentValue : 0)
      );
      if (cur < cleanFloor) {
        tx.update(seqRef, {
          currentValue: cleanFloor,
          updatedByUid: uid,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch {
    // Non-blocking for non-admin roles if multi-step jump is restricted by rules
  }
}
