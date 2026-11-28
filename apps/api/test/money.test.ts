/** Money paths around the ledger: waivers, credits, promissory financing and voided stays. */
import { eq } from 'drizzle-orm';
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

  it('cannot mark its PhilHealth claim as transmitted', async () => {
    const stay = await stayAwaitingSettlement(h, { patientIndex: 7, bedIndex: 5 });
    const cfo = await h.staff('HOSPITAL_CFO');
    expect((await cfo.post(`${stay.base}/void`, { reason: 'Admitted by mistake, test' })).status).toBe(200);
    const res = await stay.claims.post(`/api/v1/staff/claims/${stay.detail.philhealth.id}/mark-transmitted`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STAY_VOIDED');
  });
});
