import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { seedTestFixtures } from '../server/testFixtures';
import { createCustomerVerificationToken } from '../server/customerVerificationToken';
import { resetGlobalMemoryRateLimiterForTests } from '../server/rateLimiter';
import {
  createTestUser,
  extractCookiesFromHeaders,
  grantStaffServiceAccess,
  performFourLayerLogin,
  seedLegacyTestUser,
} from './testAuthHelper';

interface ApiRes {
  status: number;
  body: any;
  headers: Headers;
  cookies: Record<string, string>;
}

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  body?: unknown,
  cookies: Record<string, string> = {}
): Promise<ApiRes> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  const setCookies: string[] =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  return {
    status: res.status,
    body: parsed,
    headers: res.headers,
    cookies: extractCookiesFromHeaders(setCookies),
  };
}

function startHarness(options?: { enableRateLimit?: boolean }) {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });

  const app = createApp(securityStore, {
    phase03Store,
    erpStore,
    enableRateLimit: Boolean(options?.enableRateLimit),
  });
  const server = http.createServer(app);
  return { server, securityStore, phase03Store, erpStore };
}

test('SL-007-DA-P0-01: Public enumeration rejected, token binding/expiry enforced, and public OTP flow works', async () => {
  const { server, erpStore, securityStore } = startHarness({ enableRateLimit: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminCookies = (
      await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105')
    ).cookies;

    // Seed a realistic customer with full sensitive PII
    const createdRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Rasheda Khatun',
        fatherOrHusbandName: 'Mizanur Sk',
        mobile: '9832011122',
        whatsapp: '9832011122',
        email: 'rasheda.private@example.com',
        dob: '1993-08-14',
        village: 'Mamudpur',
        district: 'Murshidabad',
        pinCode: '742406',
        panNumber: 'BNZPM2501F',
        aadhaarNumber: '456789012345',
        voterId: 'WBX9988776',
      },
      adminCookies
    );
    assert.equal(createdRes.status, 201);
    const custId = createdRes.body.data.customerId as string;
    const missingId = 'MCC-2099-00-999999';

    // 1. Unauthenticated enumeration rejected identically for existing and nonexistent IDs (no oracle)
    const anonExisting = await apiReq(baseUrl, 'GET', `/api/public/customers/verify/${custId}`);
    const anonMissing = await apiReq(baseUrl, 'GET', `/api/public/customers/verify/${missingId}`);
    assert.equal(anonExisting.status, 401);
    assert.equal(anonMissing.status, 401);
    assert.equal(anonExisting.body.data, null);
    assert.equal(anonMissing.body.data, null);
    assert.equal(anonExisting.body.message, anonMissing.body.message);

    // 2. Invalid, tampered, wrong-customer, wrong-purpose, and expired tokens rejected with 401
    const malformed = await apiReq(
      baseUrl,
      'GET',
      `/api/public/customers/verify/${custId}?sig=custv1.invalid.tamper`
    );
    assert.equal(malformed.status, 401);

    const otherCust = erpStore.customers.find((c) => c.customerId !== custId);
    assert.ok(otherCust);
    const mintedOther = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${encodeURIComponent(otherCust.customerId)}/verification-token`,
      undefined,
      adminCookies
    );
    assert.equal(mintedOther.status, 200);
    const wrongBinding = await apiReq(
      baseUrl,
      'GET',
      `/api/public/customers/verify/${custId}?sig=${encodeURIComponent(mintedOther.body.data.token)}`
    );
    assert.equal(wrongBinding.status, 401);

    const expiredToken = createCustomerVerificationToken(custId, {
      ttlSeconds: 60,
      nowMs: Date.now() - 180_000,
    }).token;
    const expiredRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/customers/verify/${custId}?sig=${encodeURIComponent(expiredToken)}`
    );
    assert.equal(expiredRes.status, 401);

    // 3. Valid minted token returns minimal card details ONLY — never full PAN/Aadhaar/DOB/email/voterId/mobile
    const mintedRes = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${encodeURIComponent(custId)}/verification-token`,
      undefined,
      adminCookies
    );
    assert.equal(mintedRes.status, 200);
    assert.ok(mintedRes.body.data.token.startsWith('custv1.'));
    const validRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/customers/verify/${custId}?sig=${encodeURIComponent(mintedRes.body.data.token)}`
    );
    assert.equal(validRes.status, 200);
    const pubData = validRes.body.data;
    assert.equal(pubData.customerId, custId);
    assert.equal(pubData.fullName, 'Rasheda Khatun');
    assert.equal(pubData.maskedMobile, '+91 ••••••1122');
    for (const forbiddenKey of [
      'pan',
      'panNumber',
      'panMasked',
      'aadhaar',
      'aadhaarNumber',
      'aadhaarEncrypted',
      'aadhaarLast4',
      'aadhaarMasked',
      'dob',
      'email',
      'voterId',
      'mobile',
      'whatsapp',
      'notesAndFollowUps',
      'contactHistory',
      'consentHistory',
    ]) {
      assert.equal(forbiddenKey in pubData, false, `Public response must not contain ${forbiddenKey}`);
    }

    // 4. Legacy raw-mobile /reveal bypass WITHOUT OTP verification is blocked
    const rawMobileBypass = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/reveal`,
      { mobile: '9832011122' }
    );
    assert.equal(rawMobileBypass.status, 401);

    // 5. Uniform 403 on wrong mobile or nonexistent customer during OTP send (no enumeration oracle)
    const wrongMobSend = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/otp/send`,
      { mobile: '9000099999' }
    );
    const missingIdSend = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${missingId}/otp/send`,
      { mobile: '9832011122' }
    );
    assert.equal(wrongMobSend.status, 403);
    assert.equal(missingIdSend.status, 403);
    assert.equal(wrongMobSend.body.message, missingIdSend.body.message);

    // 6. Legitimate two-step OTP flow succeeds, rejects wrong OTP, and issues a short-lived reveal token
    const otpSend = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/otp/send`,
      { mobile: '9832011122' }
    );
    assert.equal(otpSend.status, 200);
    assert.ok(otpSend.body.data.challengeId);
    assert.ok(otpSend.body.data.sandboxOtpPreview);

    const wrongOtp = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/otp/verify`,
      { challengeId: otpSend.body.data.challengeId, otp: '000000' }
    );
    assert.equal(wrongOtp.status, 401);

    const rightOtp = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/otp/verify`,
      {
        challengeId: otpSend.body.data.challengeId,
        otp: otpSend.body.data.sandboxOtpPreview,
      }
    );
    assert.equal(rightOtp.status, 200);
    assert.equal(rightOtp.body.data.customerId, custId);
    assert.ok(rightOtp.body.data.verificationToken);
    assert.equal('panNumber' in rightOtp.body.data, false);
    assert.equal('aadhaarEncrypted' in rightOtp.body.data, false);

    // Challenge is single-use: replaying it fails
    const replayOtp = await apiReq(
      baseUrl,
      'POST',
      `/api/public/customers/verify/${custId}/otp/verify`,
      {
        challengeId: otpSend.body.data.challengeId,
        otp: otpSend.body.data.sandboxOtpPreview,
      }
    );
    assert.equal(replayOtp.status, 401);

    // Issued OTP reveal token grants access to GET /verify/:customerId
    const verifyViaOtpToken = await apiReq(
      baseUrl,
      'GET',
      `/api/public/customers/verify/${custId}?sig=${encodeURIComponent(rightOtp.body.data.verificationToken)}`
    );
    assert.equal(verifyViaOtpToken.status, 200);
    assert.equal(verifyViaOtpToken.body.data.fullName, 'Rasheda Khatun');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SL-007-DA-P0-01: Repeated public enumeration and OTP attempts are rate-limited (429)', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const { server } = startHarness({ enableRateLimit: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    let verify429 = false;
    for (let i = 1; i <= 25; i++) {
      const res = await apiReq(
        baseUrl,
        'GET',
        `/api/public/customers/verify/MCC-2026-27-${String(i).padStart(6, '0')}`
      );
      if (res.status === 429) {
        verify429 = true;
        assert.ok(res.headers.get('retry-after'), 'Expected Retry-After header on 429 verify response');
        break;
      }
      assert.equal(res.status, 401);
    }
    assert.equal(verify429, true, 'Public customer verification enumeration must trigger 429 rate limit');

    let otp429 = false;
    for (let i = 1; i <= 12; i++) {
      const res = await apiReq(
        baseUrl,
        'POST',
        `/api/public/customers/verify/MCC-2026-27-000001/otp/send`,
        { mobile: '9876543210' }
      );
      if (res.status === 429) {
        otp429 = true;
        assert.ok(res.headers.get('retry-after'), 'Expected Retry-After header on 429 OTP response');
        break;
      }
    }
    assert.equal(otp429, true, 'Repeated public OTP verification attempts must trigger 429 rate limit');
  } finally {
    resetGlobalMemoryRateLimiterForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SL-007-DA-P0-01: Internal RBAC & Ownership Enforcement (Admin/Manager vs Staff/Employee across Customer, Payments, Refunds, Deliveries, Documents & Notifications)', async () => {
  const { server, erpStore, securityStore } = startHarness({ enableRateLimit: false });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Authenticate Admin & Manager using real 4-layer flow
    const adminCookies = (
      await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105')
    ).cookies;
    const managerCookies = (
      await performFourLayerLogin(baseUrl, securityStore, 'MC2627110002', 'Manager@2026!')
    ).cookies;

    // Create two distinct STAFF users and one EMPLOYEE user
    const staffA = await createTestUser(baseUrl, adminCookies, {
      fullName: 'Staff Alpha',
      role: 'STAFF',
      mobile: '+919811100001',
    });
    const staffB = await createTestUser(baseUrl, adminCookies, {
      fullName: 'Staff Beta',
      role: 'STAFF',
      mobile: '+919811100002',
    });
    const employeeUser = seedLegacyTestUser(securityStore, {
      role: 'EMPLOYEE',
      fullName: 'Employee Restricted',
      mobile: '+919811100003',
    });

    const staffACookies = (
      await performFourLayerLogin(baseUrl, securityStore, staffA.userId, staffA.password)
    ).cookies;
    const staffBCookies = (
      await performFourLayerLogin(baseUrl, securityStore, staffB.userId, staffB.password)
    ).cookies;
    const empCookies = (
      await performFourLayerLogin(baseUrl, securityStore, employeeUser.userId, employeeUser.password)
    ).cookies;

    const paidService =
      erpStore.services.find(
        (s) => s.status === 'Active' && s.availability === 'Available' && Number(s.customerCharge || 0) >= 50
      ) ?? erpStore.services[0];
    const firstServiceId = paidService.serviceId;
    await grantStaffServiceAccess(baseUrl, adminCookies, managerCookies, staffA.userId, [firstServiceId]);
    await grantStaffServiceAccess(baseUrl, adminCookies, managerCookies, staffB.userId, [firstServiceId]);

    // Admin creates an unrelated Customer X with sensitive PII, application, payment, refund, delivery, document, and notification
    const custXRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Confidential Customer X',
        mobile: '9876500011',
        email: 'secret.x@example.com',
        dob: '1990-01-01',
        village: 'Kandi',
        district: 'Murshidabad',
        panNumber: 'ABCDE1234F',
        aadhaarNumber: '998877665544',
        voterId: 'WBX0001112',
      },
      adminCookies
    );
    assert.equal(custXRes.status, 201);
    const custXId = custXRes.body.data.customerId as string;

    // Customer Y created by Staff A (authorized for Staff A, NOT Staff B, NOT Employee)
    const custYRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Staff A Customer Y',
        mobile: '9876500022',
        email: 'staffa.y@example.com',
        dob: '1994-05-05',
        village: 'Domkal',
        district: 'Murshidabad',
        panNumber: 'ZYXWV9876Q',
      },
      staffACookies
    );
    assert.equal(custYRes.status, 201);
    const custYId = custYRes.body.data.customerId as string;

    // Customer Z assigned to Employee via an application created by Admin & assigned to Employee
    const custZRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Employee Customer Z',
        mobile: '9876500033',
        email: 'emp.z@example.com',
        dob: '1996-06-06',
        village: 'Berhampore',
        district: 'Murshidabad',
        panNumber: 'LMNOP4321K',
      },
      adminCookies
    );
    assert.equal(custZRes.status, 201);
    const custZId = custZRes.body.data.customerId as string;

    // Admin creates App for Customer X & assigns to Staff B (so Staff B can access X, Staff A CANNOT!)
    const appXRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/applications',
      {
        customerId: custXId,
        serviceId: firstServiceId,
        unitCharge: 100,
        submitMode: 'Draft',
        assignedStaffId: staffB.userId,
        formData: {},
      },
      adminCookies
    );
    assert.equal(appXRes.status, 201, `appXRes failed: ${appXRes.body?.message}`);
    const appXNo = appXRes.body.data.applicationNo as string;

    // Admin records payment & refund on App X, adds document, notification, and marks delivery
    const payXRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/payments',
      {
        applicationNo: appXNo,
        amount: 50,
        paymentMethod: 'Cash',
        notes: 'Secret payment X',
      },
      adminCookies
    );
    assert.equal(payXRes.status, 201);
    const txnXId = payXRes.body.data.transactionId as string;

    const refundXRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/refunds',
      {
        applicationNo: appXNo,
        originalTransactionId: txnXId,
        refundAmount: 10,
        refundMethod: 'Cash',
        refundReason: 'Partial test adjustment',
      },
      adminCookies
    );
    assert.equal(refundXRes.status, 201);

    const docXRes = await apiReq(
      baseUrl,
      'POST',
      `/api/erp/applications/${appXNo}/documents`,
      {
        docKey: 'id_proof',
        category: 'ID Proof',
        originalName: 'secret_x_doc.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 2048,
        storagePath: `applications/${appXNo}/secret_x_doc.pdf`,
      },
      adminCookies
    );
    assert.equal(docXRes.status, 201);
    const docXUuid = docXRes.body.data.document.fileUuid as string;

    const notifXRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/notifications/send',
      {
        customerId: custXId,
        applicationNo: appXNo,
        channel: 'DASHBOARD',
        eventKey: 'MANUAL_ALERT',
        messagePreview: 'Confidential notification X',
      },
      adminCookies
    );
    assert.equal(notifXRes.status, 201);

    const deliveryXRes = await apiReq(
      baseUrl,
      'POST',
      `/api/erp/applications/${appXNo}/delivery`,
      {
        deliverableType: 'Printed Certificate',
        deliveryMethod: 'Physical Handover',
        receivedBy: 'Confidential Receiver X',
        handoverConfirmed: true,
        status: 'Delivered',
      },
      adminCookies
    );
    assert.equal(deliveryXRes.status, 201, `deliveryXRes failed: ${deliveryXRes.body?.message}`);

    // Admin also creates an UNASSIGNED queue app for Customer X2 -> Staff A must NOT see X2 customer PII
    const custX2Res = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Unassigned Queue Customer X2',
        mobile: '9876500099',
        email: 'queue.x2@example.com',
        dob: '1991-09-09',
        village: 'Lalgola',
        district: 'Murshidabad',
        panNumber: 'QUEUE1234Z',
      },
      adminCookies
    );
    assert.equal(custX2Res.status, 201);
    const custX2Id = custX2Res.body.data.customerId as string;

    const appX2UnassignedRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/applications',
      {
        customerId: custX2Id,
        serviceId: firstServiceId,
        submitMode: 'Draft',
        formData: {},
      },
      adminCookies
    );
    assert.equal(appX2UnassignedRes.status, 201, `appX2UnassignedRes failed: ${appX2UnassignedRes.body?.message}`);
    const appX2No = appX2UnassignedRes.body.data.applicationNo as string;
    const x2AppRecord = erpStore.applications.find((a) => a.applicationNo === appX2No);
    assert.ok(x2AppRecord);
    x2AppRecord.assignedStaffId = null;
    x2AppRecord.createdBy = 'MC2627110001';

    // Assign App Z to Employee
    const appZRes = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/applications',
      {
        customerId: custZId,
        serviceId: firstServiceId,
        submitMode: 'Draft',
        assignedStaffId: employeeUser.userId,
        formData: {},
      },
      adminCookies
    );
    assert.equal(appZRes.status, 201, `appZRes failed: ${appZRes.body?.message}`);

    // ------------------------------------------------------------------------
    // A. Admin & Manager authorized access continues to work AND masks full PAN/Aadhaar
    // ------------------------------------------------------------------------
    const adminList = await apiReq(baseUrl, 'GET', '/api/erp/customers', undefined, adminCookies);
    assert.equal(adminList.status, 200);
    const adminCustX = adminList.body.data.find((c: any) => c.customerId === custXId);
    assert.ok(adminCustX);
    assert.equal(adminCustX.panNumber, 'XXXXXX234F');
    assert.notEqual(adminCustX.panNumber, 'ABCDE1234F');
    assert.equal('aadhaarEncrypted' in adminCustX, false);

    const adminDetailX = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${custXId}`,
      undefined,
      adminCookies
    );
    assert.equal(adminDetailX.status, 200);
    assert.equal(adminDetailX.body.data.customer.panNumber, 'XXXXXX234F');
    assert.equal(adminDetailX.body.data.customer.email, 'secret.x@example.com');
    assert.equal(adminDetailX.body.data.payments.length, 1);
    assert.equal(adminDetailX.body.data.refunds.length, 1);
    assert.equal(adminDetailX.body.data.documents.length, 1);
    assert.equal(adminDetailX.body.data.deliveries.length, 1);

    const mgrList = await apiReq(baseUrl, 'GET', '/api/erp/customers', undefined, managerCookies);
    assert.equal(mgrList.status, 200);
    assert.ok(mgrList.body.data.some((c: any) => c.customerId === custXId));

    const mgrDetailX = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${custXId}`,
      undefined,
      managerCookies
    );
    assert.equal(mgrDetailX.status, 200);
    assert.equal(mgrDetailX.body.data.customer.panNumber, 'XXXXXX234F');
    assert.equal('aadhaarEncrypted' in mgrDetailX.body.data.customer, false);

    // ------------------------------------------------------------------------
    // B. STAFF A access isolation: can see Cust Y, CANNOT see Cust X or X2
    // ------------------------------------------------------------------------
    const staffAList = await apiReq(baseUrl, 'GET', '/api/erp/customers', undefined, staffACookies);
    assert.equal(staffAList.status, 200);
    const staffAIds = new Set(staffAList.body.data.map((c: any) => c.customerId));
    assert.equal(staffAIds.has(custYId), true, 'Staff A should see customer Y created by Staff A');
    assert.equal(staffAIds.has(custXId), false, 'Staff A must NOT see unrelated customer X');
    assert.equal(staffAIds.has(custX2Id), false, 'Staff A must NOT see unassigned queue customer X2');

    const staffACustYInList = staffAList.body.data.find((c: any) => c.customerId === custYId);
    assert.equal(staffACustYInList.panNumber, 'XXXXXX876Q');
    assert.equal(staffACustYInList.email, '', 'Staff customer listing must redact email PII');
    assert.equal(staffACustYInList.dob, '', 'Staff customer listing must redact dob PII');

    // Direct-ID bypass attempts by Staff A against Customer X and Customer X2 MUST return 403
    for (const targetCid of [custXId, custX2Id]) {
      const directDetail = await apiReq(
        baseUrl,
        'GET',
        `/api/erp/customers/${targetCid}`,
        undefined,
        staffACookies
      );
      assert.equal(directDetail.status, 403, `Direct-ID customer read ${targetCid} must return 403 for Staff A`);

      const directToken = await apiReq(
        baseUrl,
        'GET',
        `/api/erp/customers/${targetCid}/verification-token`,
        undefined,
        staffACookies
      );
      assert.equal(directToken.status, 403);

      const directPublic = await apiReq(
        baseUrl,
        'GET',
        `/api/public/customers/verify/${targetCid}`,
        undefined,
        staffACookies
      );
      assert.equal(directPublic.status, 403);

      const dupCheck = await apiReq(
        baseUrl,
        'POST',
        '/api/erp/applications/check-duplicate',
        { customerId: targetCid, serviceId: firstServiceId },
        staffACookies
      );
      assert.equal(dupCheck.status, 403);
    }

    // Staff A direct-ID read on Customer Y (created by Staff A) succeeds with minimal PII
    const staffADetailY = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${custYId}`,
      undefined,
      staffACookies
    );
    assert.equal(staffADetailY.status, 200);
    assert.equal(staffADetailY.body.data.customer.panNumber, 'XXXXXX876Q');
    assert.equal(staffADetailY.body.data.customer.email, '');
    assert.equal(staffADetailY.body.data.customer.dob, '');
    assert.deepEqual(staffADetailY.body.data.customer.notesAndFollowUps, []);

    // Unassigned application detail endpoint must NOT leak Customer X2 PII to Staff A
    const appX2DetailStaffA = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/applications/${appX2No}`,
      undefined,
      staffACookies
    );
    assert.equal(appX2DetailStaffA.status, 200);
    assert.equal(appX2DetailStaffA.body.data.customer, null);

    // Staff A cannot access Staff B's Customer X via payments, invoices, receipts, deliveries, documents, notifications, or mutations
    const staffAPayments = await apiReq(baseUrl, 'GET', '/api/erp/payments', undefined, staffACookies);
    assert.equal(staffAPayments.status, 200);
    assert.equal(
      staffAPayments.body.data.payments.some((p: any) => p.customerId === custXId),
      false,
      'Staff A must NOT see Customer X payments'
    );
    assert.equal(staffAPayments.body.data.refunds.length, 0, 'Staff A must NOT see refund ledger');
    assert.equal(staffAPayments.body.data.expenses.length, 0, 'Staff A must NOT see expense ledger');

    const staffAReceipts = await apiReq(baseUrl, 'GET', '/api/erp/receipts', undefined, staffACookies);
    assert.equal(staffAReceipts.status, 200);
    assert.equal(
      staffAReceipts.body.data.some((r: any) => r.customerId === custXId),
      false
    );

    const staffAInvoices = await apiReq(baseUrl, 'GET', '/api/erp/invoices', undefined, staffACookies);
    assert.equal(staffAInvoices.status, 200);
    assert.equal(
      staffAInvoices.body.data.some((inv: any) => inv.customerId === custXId),
      false
    );

    const staffADeliveries = await apiReq(baseUrl, 'GET', '/api/erp/deliveries', undefined, staffACookies);
    assert.equal(staffADeliveries.status, 200);
    assert.equal(
      staffADeliveries.body.data.some((d: any) => d.customerId === custXId),
      false
    );

    const staffANotifs = await apiReq(baseUrl, 'GET', '/api/erp/notifications', undefined, staffACookies);
    assert.equal(staffANotifs.status, 200);
    assert.equal(
      staffANotifs.body.data.some((n: any) => n.customerId === custXId),
      false
    );

    const staffASendNotifX = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/notifications/send',
      { customerId: custXId, messagePreview: 'Unauthorized ping' },
      staffACookies
    );
    assert.equal(staffASendNotifX.status, 403);

    const staffADocX = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/documents/${docXUuid}/download`,
      undefined,
      staffACookies
    );
    assert.equal(staffADocX.status, 403);

    const staffAPayX = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/payments',
      { applicationNo: appXNo, amount: 10, paymentMethod: 'Cash' },
      staffACookies
    );
    assert.equal(staffAPayX.status, 403);

    // Staff A dashboard summary counts only visible customers/payments
    const staffADash = await apiReq(baseUrl, 'GET', '/api/erp/dashboard-summary', undefined, staffACookies);
    assert.equal(staffADash.status, 200);
    assert.equal(staffADash.body.data.kpis.totalCustomers, 1);
    assert.equal(
      staffADash.body.data.recentPayments.some((p: any) => p.customerId === custXId),
      false
    );

    // Staff B (assigned to App X) CAN access Customer X profile, with minimal PII and no refunds
    const staffBDetailX = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/customers/${custXId}`,
      undefined,
      staffBCookies
    );
    assert.equal(staffBDetailX.status, 200);
    assert.equal(staffBDetailX.body.data.customer.panNumber, 'XXXXXX234F');
    assert.equal(staffBDetailX.body.data.customer.email, '');
    assert.equal(staffBDetailX.body.data.customer.voterId, undefined);
    assert.equal(staffBDetailX.body.data.refunds.length, 0);
    assert.equal(staffBDetailX.body.data.documents.length, 1);

    // If Staff A obtains EDIT custom permission, syncing/updating unrelated Customer X is still blocked (403 / no overwrite)
    staffA.user.customPermissions = { 'customers.EDIT': true };
    const staffAEditX = await apiReq(
      baseUrl,
      'PUT',
      `/api/erp/customers/${custXId}`,
      { fullName: 'Hijacked Customer X' },
      staffACookies
    );
    assert.equal(staffAEditX.status, 403);

    const staffASyncOverwriteX = await apiReq(
      baseUrl,
      'POST',
      '/api/erp/customers/sync',
      {
        customers: [
          {
            customerId: custXId,
            fullName: 'Overwritten By Staff A',
            mobile: '9876500011',
            updatedAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ],
      },
      staffACookies
    );
    assert.equal(staffASyncOverwriteX.status, 200);
    assert.equal(staffASyncOverwriteX.body.data.syncedCount, 0);
    const verifyUnchangedX = erpStore.customers.find((c) => c.customerId === custXId);
    assert.equal(verifyUnchangedX?.fullName, 'Confidential Customer X');

    // ------------------------------------------------------------------------
    // C. EMPLOYEE access isolation: sees ONLY Customer Z (assigned), never X/X2/Y, no payments/refunds
    // ------------------------------------------------------------------------
    const empList = await apiReq(baseUrl, 'GET', '/api/erp/customers', undefined, empCookies);
    assert.equal(empList.status, 200);
    const empIds = new Set(empList.body.data.map((c: any) => c.customerId));
    assert.equal(empIds.has(custZId), true, 'Employee should see customer Z assigned to them');
    assert.equal(empIds.has(custXId), false, 'Employee must NOT see unrelated customer X');
    assert.equal(empIds.has(custYId), false, 'Employee must NOT see unrelated customer Y');
    assert.equal(empIds.has(custX2Id), false, 'Employee must NOT see unassigned customer X2');

    const empDirectX = await apiReq(baseUrl, 'GET', `/api/erp/customers/${custXId}`, undefined, empCookies);
    assert.equal(empDirectX.status, 403);
    const empDirectY = await apiReq(baseUrl, 'GET', `/api/erp/customers/${custYId}`, undefined, empCookies);
    assert.equal(empDirectY.status, 403);

    const empDirectZ = await apiReq(baseUrl, 'GET', `/api/erp/customers/${custZId}`, undefined, empCookies);
    assert.equal(empDirectZ.status, 200);
    assert.equal(empDirectZ.body.data.customer.panNumber, 'XXXXXX321K');
    assert.equal(empDirectZ.body.data.customer.email, '');
    assert.equal(empDirectZ.body.data.customer.dob, '');
    assert.equal(empDirectZ.body.data.payments.length, 0);
    assert.equal(empDirectZ.body.data.refunds.length, 0);

    // Employee blocked from unassigned application App X2 (even direct ID)
    const empUnassignedApp = await apiReq(
      baseUrl,
      'GET',
      `/api/erp/applications/${appX2No}`,
      undefined,
      empCookies
    );
    assert.equal(empUnassignedApp.status, 403);

    // Employee scoped receipts/invoices/deliveries/notifications
    const empPayments = await apiReq(baseUrl, 'GET', '/api/erp/payments', undefined, empCookies);
    assert.equal(empPayments.status, 403);
    const empReceipts = await apiReq(baseUrl, 'GET', '/api/erp/receipts', undefined, empCookies);
    assert.equal(empReceipts.status, 200);
    assert.equal(empReceipts.body.data.some((r: any) => r.customerId === custXId), false);
    const empInvoices = await apiReq(baseUrl, 'GET', '/api/erp/invoices', undefined, empCookies);
    assert.equal(empInvoices.status, 200);
    assert.equal(empInvoices.body.data.some((inv: any) => inv.customerId === custXId), false);
    const empDeliveries = await apiReq(baseUrl, 'GET', '/api/erp/deliveries', undefined, empCookies);
    assert.equal(empDeliveries.status, 200);
    assert.equal(empDeliveries.body.data.some((d: any) => d.customerId === custXId), false);
    const empNotifs = await apiReq(baseUrl, 'GET', '/api/erp/notifications', undefined, empCookies);
    assert.equal(empNotifs.status, 200);
    assert.equal(empNotifs.body.data.some((n: any) => n.customerId === custXId), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
