/** Money paths around the ledger: waivers, credits, promissory financing and installments, and voided stays. */
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema';
import { createHarness, idem, stayAwaitingSettlement, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

type Stay = Awaited<ReturnType<typeof stayAwaitingSettlement>>;

// The harness bill: 6,000 room + 900 lab + 350 excluded kit + 5,000 PF, less 4,000 PhilHealth.
const DUE = 825_000;
const LAB = 90_000;

const chargeId = (stay: Stay, code: string): string =>
  stay.detail.charges.find((c: { code: string }) => c.code === code).id;

async function dispute(stay: Stay, code: string): Promise<string> {
  const res = await stay.billing.post(`${stay.base}/disputes`, {
    chargeId: chargeId(stay, code),
    category: 'NOT_RECEIVED',
    reason: 'Patient says this was never given.',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.disputes[0].id;
}

const resolve = (
  staff: Awaited<ReturnType<Harness['staff']>>,
  id: string,
  decision: 'WAIVE' | 'UPHOLD' = 'WAIVE',
) =>
  staff.post(`/api/v1/staff/disputes/${id}/resolve`, { decision, note: 'Checked against the chart record.' });

const pay = (stay: Stay, amountCents: number) =>
  stay.billing.post(
    `${stay.base}/payments`,
    { amountCents, rail: 'CASH', payerName: 'Ana Cruz' },
    { 'idempotency-key': idem() },
  );

const detail = async (stay: Stay) => (await stay.billing.get(stay.base)).body;

function expectReconciled(l: Record<string, number>) {
  expect(l.grossCents).toBe(
    l.vatExemptionCents! +
      l.seniorPwdDiscountCents! +
      l.philhealthCents! +
      l.hmoCents! +
      l.netPatientDueCents!,
  );
  expect(l.balanceCents! - l.creditCents!).toBe(l.netPatientDueCents! - l.paidCents! - l.financedCents!);
}

describe('waivers', () => {
  it('needs the CFO above ₱5,000 and leaves the ledger untouched when refused', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 0, bedIndex: 0 });
    const id = await dispute(stay, 'RB-WARD'); // ₱6,000
    const billing2 = await h.staff('BILLING_SPECIALIST', 1);
    const refused = await resolve(billing2, id);
    expect(refused.status).toBe(403);
    expect((await detail(stay)).ledger.netPatientDueCents).toBe(DUE);

    const cfo = await h.staff('HOSPITAL_CFO');
    expect((await resolve(cfo, id)).status).toBe(200);
    const { ledger } = await detail(stay);
    expect(ledger.grossCents).toBe(625_000);
    expect(ledger.netPatientDueCents).toBe(225_000);
    expectReconciled(ledger);

    const again = await resolve(cfo, id);
    expect(again.body.error.code).toBe('ALREADY_RESOLVED');
  });

  it('records a credit when a waiver lands after the money was collected', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 2, bedIndex: 1 });
    expect((await pay(stay, DUE - 25_000)).status).toBe(201);
    const id = await dispute(stay, 'LAB-CBC');
    const res = await resolve(await h.staff('BILLING_SPECIALIST', 1), id);
    expect(res.status).toBe(200);
    expect(res.body.creditCents).toBe(LAB - 25_000);

    const after = await detail(stay);
    expect(after.ledger.balanceCents).toBe(0);
    expect(after.ledger.creditCents).toBe(LAB - 25_000);
    expect(after.ledger.paidCents).toBe(DUE - 25_000);
    expectReconciled(after.ledger);
    expect(after.encounter.stage).toBe('CLEARED');
    expect(after.gatePasses).toHaveLength(1);
  });

  it('holds the exit pass while a dispute is open, even when the balance is paid', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 4, bedIndex: 2 });
    const id = await dispute(stay, 'LAB-CBC');
    expect((await pay(stay, DUE)).status).toBe(201);
    const held = await detail(stay);
    expect(held.encounter.stage).toBe('PENDING_SETTLEMENT');
    expect(held.gatePasses).toHaveLength(0);

    expect((await resolve(await h.staff('BILLING_SPECIALIST', 1), id, 'UPHOLD')).status).toBe(200);
    const cleared = await detail(stay);
    expect(cleared.encounter.stage).toBe('CLEARED');
    expect(cleared.gatePasses).toHaveLength(1);
  });
});

describe('patient-only excess on a waived room charge', () => {
  // A room-upgrade difference is the part of a payer-covered room line above the payer's
  // allowance. An EXCLUDED line is already fully the patient's, so it carries no excess.
  async function admit(patientIndex: number, bedIndex: number) {
    const billing = await h.staff('BILLING_SPECIALIST');
    const claims = await h.staff('CLAIMS_ENCODER');
    const doctor = await h.staff('ATTENDING_PHYSICIAN');
    const admitted = await billing.post('/api/v1/staff/encounters', {
      patientId: h.fixture.patients[patientIndex]!.id,
      bedId: h.fixture.beds[bedIndex]!.id,
      attendingPhysicianId: doctor.user.id,
      primaryDiagnosis: 'Community-acquired pneumonia',
      icd10Code: 'J18.9',
    });
    expect(admitted.status, JSON.stringify(admitted.body)).toBe(201);
    const base = `/api/v1/staff/encounters/${admitted.body.encounter.id}`;
    const ok = async (p: ReturnType<typeof billing.post>) => {
      const r = await p;
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      return r.body;
    };
    const charge = (
      code: string,
      category: 'ROOM_AND_BOARD' | 'LABORATORY',
      unitPriceCents: number,
      coverage: 'COVERED' | 'EXCLUDED',
    ) =>
      ok(
        billing.post(`${base}/charges`, {
          code,
          description: `${code} line`,
          category,
          quantity: 1,
          unitPriceCents,
          coverage,
        }),
      );
    const lineId = (body: { charges: { id: string; code: string }[] }, code: string) =>
      body.charges.find((c) => c.code === code)!.id;
    return { billing, claims, base, ok, charge, lineId };
  }

  async function waive(stay: Awaited<ReturnType<typeof admit>>, chargeId: string) {
    const filed = await stay.billing.post(`${stay.base}/disputes`, {
      chargeId,
      category: 'NOT_RECEIVED',
      reason: 'Patient says this room was never used.',
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    return resolve(await h.staff('HOSPITAL_CFO'), filed.body.disputes[0].id);
  }

  it('drops the upgrade with its covered room line and bills the excluded line once', async () => {
    const stay = await admit(9, 7);
    await stay.charge('RB-WARD', 'ROOM_AND_BOARD', 600_000, 'COVERED');
    await stay.charge('RB-COMPANION', 'ROOM_AND_BOARD', 150_000, 'EXCLUDED');
    const posted = await stay.charge('LAB-CBC', 'LABORATORY', 200_000, 'COVERED');
    await stay.ok(
      stay.claims.put(`${stay.base}/philhealth`, { caseRateCode: 'CAP-MR', hciCents: 300_000, pfCents: 0 }),
    );
    const before = await stay.ok(
      stay.billing.put(`${stay.base}/adjustments`, { roomUpgradeExcessCents: 100_000, pfCeilingCents: null }),
    );
    // 9,500 gross; patient-only 1,500 excluded + 1,000 upgrade; PhilHealth 3,000; shortfall 4,000.
    expect(before.ledger.grossCents).toBe(950_000);
    expect(before.ledger.nonCoveredCents).toBe(250_000);
    expect(before.ledger.philhealthCents).toBe(300_000);
    expect(before.ledger.netPatientDueCents).toBe(650_000);
    expectReconciled(before.ledger);

    const res = await waive(stay, stay.lineId(posted, 'RB-WARD'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = (await stay.billing.get(stay.base)).body;
    expect(after.encounter.roomUpgradeExcessCents).toBe(0);
    // 3,500 left: the 1,500 excluded line is the patient's; PhilHealth covers the 2,000 lab.
    expect(after.ledger.grossCents).toBe(350_000);
    expect(after.ledger.nonCoveredCents).toBe(150_000);
    expect(after.ledger.philhealthCents).toBe(200_000);
    expect(after.ledger.coverageShortfallCents).toBe(0);
    expect(after.ledger.netPatientDueCents).toBe(150_000);
    expectReconciled(after.ledger);
  });

  it('does not count a removed room line, so the waiver goes through', async () => {
    const stay = await admit(3, 8);
    const first = await stay.charge('RB-OLD', 'ROOM_AND_BOARD', 200_000, 'COVERED');
    await stay.ok(
      stay.billing.post(`${stay.base}/charges/${stay.lineId(first, 'RB-OLD')}/remove`, {
        reason: 'Posted to the wrong stay',
      }),
    );
    await stay.charge('RB-WARD', 'ROOM_AND_BOARD', 300_000, 'COVERED');
    const posted = await stay.charge('LAB-CBC', 'LABORATORY', 100_000, 'COVERED');
    await stay.ok(
      stay.claims.put(`${stay.base}/philhealth`, { caseRateCode: 'CAP-MR', hciCents: 150_000, pfCents: 0 }),
    );
    const before = await stay.ok(
      stay.billing.put(`${stay.base}/adjustments`, { roomUpgradeExcessCents: 100_000, pfCeilingCents: null }),
    );
    expect(before.ledger.grossCents).toBe(400_000);
    expect(before.ledger.netPatientDueCents).toBe(250_000);

    // Before the fix the removed ₱2,000 line kept the ₱1,000 upgrade alive with no room
    // charge left under it, and the waterfall refused the waiver (422).
    const res = await waive(stay, stay.lineId(posted, 'RB-WARD'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = (await stay.billing.get(stay.base)).body;
    expect(after.encounter.roomUpgradeExcessCents).toBe(0);
    expect(after.ledger.grossCents).toBe(100_000);
    expect(after.ledger.nonCoveredCents).toBe(0);
    expect(after.ledger.philhealthCents).toBe(100_000);
    expect(after.ledger.netPatientDueCents).toBe(0);
    expectReconciled(after.ledger);
  });
});

describe('promissory financing', () => {
  const note = (stay: Stay, principalCents: number) =>
    stay.billing.post(`${stay.base}/promissory-notes`, {
      borrowerName: 'Ana Cruz',
      relationship: 'SELF',
      idType: 'PHILSYS',
      idNumber: '1234-5678-9012-3456',
      months: 3,
      principalCents,
      acceptTerms: true,
    });

  it('counts a note as financed, allows one active note and clears once covered', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 5, bedIndex: 3 });
    const tooMuch = await note(stay, DUE + 1);
    expect(tooMuch.body.error?.code).toBe('EXCEEDS_BALANCE');

    const signed = await note(stay, 500_000);
    expect(signed.status, JSON.stringify(signed.body)).toBe(201);
    expect(signed.body.ledger.financedCents).toBe(500_000);
    expect(signed.body.ledger.balanceCents).toBe(DUE - 500_000);
    expectReconciled(signed.body.ledger);
    const amounts = signed.body.promissoryNotes[0].schedule.map(
      (i: { amountCents: number }) => i.amountCents,
    );
    expect(amounts).toEqual([166_666, 166_666, 166_668]);
    expect((await note(stay, 1_000)).body.error.code).toBe('NOTE_EXISTS');

    expect((await pay(stay, DUE - 500_000)).status).toBe(201);
    const cleared = await detail(stay);
    expect(cleared.encounter.stage).toBe('CLEARED');
    expect(cleared.gatePasses).toHaveLength(1);
  });

  it('collects installments after discharge: receipts issued, financed moves to paid, note settles', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 8, bedIndex: 6 });
    const signed = await note(stay, 500_000);
    expect(signed.status, JSON.stringify(signed.body)).toBe(201);
    const signedNote = signed.body.promissoryNotes[0];
    expect((await pay(stay, DUE - 500_000)).status).toBe(201);
    expect((await detail(stay)).encounter.stage).toBe('CLEARED');
    const [frozen] = await h.db
      .select()
      .from(s.promissoryNotes)
      .where(eq(s.promissoryNotes.id, signedNote.id));

    const payInstallment = (seq: number | string, body: Record<string, string> = {}, staff = stay.billing) =>
      staff.post(`/api/v1/staff/promissory-notes/${signedNote.id}/installments/${seq}/pay`, body);

    expect((await payInstallment(1, {}, stay.doctor)).status).toBe(403);
    expect((await payInstallment(0)).body.error.code).toBe('INVALID_INSTALLMENT');
    expect((await payInstallment(4)).status).toBe(404);

    const first = await payInstallment(1);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.payment).toMatchObject({ amountCents: 166_666, rail: 'CASH', payerName: 'Ana Cruz' });
    expect(first.body.receipt.amountCents).toBe(166_666);
    expect(first.body.promissoryNote.status).toBe('ACTIVE');
    expect(first.body.ledger).toMatchObject({
      paidCents: DUE - 500_000 + 166_666,
      financedCents: 500_000 - 166_666,
      balanceCents: 0,
      creditCents: 0,
    });
    expectReconciled(first.body.ledger);
    expect((await payInstallment(1)).body.error.code).toBe('INSTALLMENT_ALREADY_PAID');

    // Two cashiers taking the same installment at once: exactly one payment is recorded.
    const race = await Promise.all([payInstallment(2), payInstallment(2)]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(race.find((r) => r.status === 409)!.body.error.code).toBe('INSTALLMENT_ALREADY_PAID');

    const last = await payInstallment(3, {
      rail: 'BANK_TRANSFER',
      payerName: 'Juan Cruz',
      externalReference: 'BT-20261128',
    });
    expect(last.status, JSON.stringify(last.body)).toBe(201);
    expect(last.body.payment).toMatchObject({
      amountCents: 166_668,
      rail: 'BANK_TRANSFER',
      payerName: 'Juan Cruz',
    });
    expect(last.body.promissoryNote.status).toBe('SETTLED');
    expect(last.body.ledger).toMatchObject({
      paidCents: DUE,
      financedCents: 0,
      balanceCents: 0,
      creditCents: 0,
    });
    expectReconciled(last.body.ledger);
    expect((await payInstallment(1)).body.error.code).toBe('NOTE_NOT_ACTIVE');

    // The signed terms never changed; the money trail is one payment and one receipt per installment.
    const [after] = await h.db
      .select()
      .from(s.promissoryNotes)
      .where(eq(s.promissoryNotes.id, signedNote.id));
    expect(after!.schedule).toEqual(frozen!.schedule);
    expect(after!.termsHash).toBe(frozen!.termsHash);
    const rows = await h.db
      .select()
      .from(s.promissoryInstallmentPayments)
      .where(eq(s.promissoryInstallmentPayments.promissoryNoteId, signedNote.id))
      .orderBy(asc(s.promissoryInstallmentPayments.sequence));
    expect(rows.map((r) => [r.sequence, r.amountCents])).toEqual([
      [1, 166_666],
      [2, 166_666],
      [3, 166_668],
    ]);
    const settled = await detail(stay);
    expect(settled.payments).toHaveLength(4);
    expect(settled.payments.reduce((sum: number, p: { amountCents: number }) => sum + p.amountCents, 0)).toBe(
      DUE,
    );
    expect(
      new Set(settled.payments.map((p: { officialReceiptNumber: string }) => p.officialReceiptNumber)).size,
    ).toBe(4);
    expect(settled.ledger).toMatchObject({
      paidCents: DUE,
      financedCents: 0,
      balanceCents: 0,
      creditCents: 0,
    });
    // The exit pass issued at discharge is untouched by later collections.
    expect(settled.gatePasses).toHaveLength(1);
    expect(settled.gatePasses[0].status).toBe('ACTIVE');
    await expect(
      h.db.delete(s.promissoryInstallmentPayments).where(eq(s.promissoryInstallmentPayments.id, rows[0]!.id)),
    ).rejects.toThrow();
  });
});

describe('voided stays', () => {
  it('cannot resolve a dispute, so no waiver or exit pass follows a void', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 6, bedIndex: 4 });
    const id = await dispute(stay, 'LAB-CBC');
    const cfo = await h.staff('HOSPITAL_CFO');
    const voided = await cfo.post(`${stay.base}/void`, { reason: 'Admitted by mistake, test' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);

    for (const decision of ['WAIVE', 'UPHOLD'] as const) {
      const res = await resolve(cfo, id, decision);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('STAY_VOIDED');
    }
    const [row] = await h.db.select().from(s.disputes).where(eq(s.disputes.id, id));
    expect(row!.status).toBe('OPEN');
    const passes = await h.db.select().from(s.gatePasses).where(eq(s.gatePasses.encounterId, stay.id));
    expect(passes).toHaveLength(0);
  });

  it('cannot mark its PhilHealth claim as transmitted or export its eSOA', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 7, bedIndex: 5 });
    const esoa = `/api/v1/staff/encounters/${stay.id}/esoa.xml`;
    expect((await stay.claims.get(esoa)).status).toBe(200);
    const cfo = await h.staff('HOSPITAL_CFO');
    expect((await cfo.post(`${stay.base}/void`, { reason: 'Admitted by mistake, test' })).status).toBe(200);
    const res = await stay.claims.post(`/api/v1/staff/claims/${stay.detail.philhealth.id}/mark-transmitted`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STAY_VOIDED');

    const exported = await stay.claims.get(esoa);
    expect(exported.status).toBe(409);
    expect(exported.body.error.code).toBe('STAY_VOIDED');
    expect(exported.headers.get('content-disposition')).toBeNull();
  });
});
