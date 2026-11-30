/**
 * Firestore Security Rules Test Suite for MUN COMPUTER ERP
 * Tests all positive and negative access control scenarios for ADMIN, MANAGER, and STAFF.
 * NOTE: Execution requires Java runtime for Firebase Emulator. If unavailable, test runs are BLOCKED.
 */

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, addDoc } from 'firebase/firestore';
import * as fs from 'fs';
import * as path from 'path';

let testEnv: RulesTestEnvironment;

const ROOT_ADMIN_UID = 'Tdzhlv7hycUNYItrcI9G0nAWf112';
const MANAGER_UID = 'fVhllWK74PaSS8Hr6ZzSltsx0Az2';
const STAFF_UID = 'staff_uid_123';
const OTHER_USER_UID = 'other_user_456';

beforeAll(async () => {
  const rules = fs.readFileSync(path.resolve(__dirname, '../docs/MUN_FINAL_ROLE_BASED_FIRESTORE_RULES.rules'), 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: 'appmuncomputerorg',
    firestore: {
      rules,
      host: 'localhost',
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  // Seed user profiles
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', ROOT_ADMIN_UID), {
      uid: ROOT_ADMIN_UID,
      userId: 'admin01',
      fullName: 'Root Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'users', MANAGER_UID), {
      uid: MANAGER_UID,
      userId: 'manager01',
      fullName: 'Branch Manager',
      role: 'MANAGER',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'users', STAFF_UID), {
      uid: STAFF_UID,
      userId: 'staff01',
      fullName: 'ERP Staff',
      role: 'STAFF',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  });
});

describe('MUN COMPUTER ERP Security Rules Tests', () => {
  test('1. Unauthenticated access denied to customers', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'customers', 'cust123')));
  });

  test('2. Root Admin can read and write customers', async () => {
    const db = testEnv.authenticatedContext(ROOT_ADMIN_UID).firestore();
    await assertSucceeds(setDoc(doc(db, 'customers', 'cust123'), {
      customerId: 'cust123',
      fullName: 'Test Customer',
      gender: 'Male',
      mobile: '9876543210',
      village: 'Village A',
      segment: 'Regular',
      status: 'Active',
      createdByUid: ROOT_ADMIN_UID,
      createdBy: 'Root Admin',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
  });

  test('3. Staff cannot create users or change roles', async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(setDoc(doc(db, 'users', 'new_user_999'), {
      uid: 'new_user_999',
      userId: 'new01',
      fullName: 'Hacker',
      role: 'ADMIN',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
  });

  test('4. Manager can create STAFF only, cannot create ADMIN', async () => {
    const db = testEnv.authenticatedContext(MANAGER_UID).firestore();
    // Attempt to create ADMIN (should fail)
    await assertFails(setDoc(doc(db, 'users', 'new_admin_999'), {
      uid: 'new_admin_999',
      userId: 'admin02',
      fullName: 'Fake Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
    // Create STAFF (should succeed)
    await assertSucceeds(setDoc(doc(db, 'users', 'new_staff_999'), {
      uid: 'new_staff_999',
      userId: 'staff02',
      fullName: 'New Staff',
      role: 'STAFF',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
  });

  test('5. OTP challenges direct client access denied', async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(setDoc(doc(db, `users/${STAFF_UID}/otpChallenges/chal123`), {
      challengeId: 'chal123',
      otpHash: 'secret_hash',
    }));
  });

  test('6. Client audit log forgery denied', async () => {
    const db = testEnv.authenticatedContext(ROOT_ADMIN_UID).firestore();
    await assertFails(addDoc(collection(db, 'audit_logs'), {
      eventType: 'FORGED_EVENT',
      summary: 'Trying to forge log',
    }));
  });

  test('7. Session ownership tampering denied', async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(setDoc(doc(db, 'sessions', 'sess_other'), {
      sessionId: 'sess_other',
      userId: OTHER_USER_UID,
      status: 'ACTIVE',
      expiresAt: '2026-12-31T23:59:59Z',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));
  });
});
