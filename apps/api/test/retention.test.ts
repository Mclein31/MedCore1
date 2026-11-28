/** The hourly purge (D13): what it deletes, what it keeps. */
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '../src/db/schema';
import { purgeExpired } from '../src/services/retention';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('retention purge', () => {
  it('deletes only stale sign-in artifacts and never the audit log', async () => {
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const facilityId = h.fixture.facility.id;
    const staffUserId = h.fixture.staff[0]!.id;
    const tag = crypto.randomUUID();

    const code = (expiresAt: Date) => ({
      facilityId,
      email: `${tag}@mail.example.test`,
      purpose: 'LOGIN' as const,
      codeHash: 'x',
      expiresAt,
    });
    const codes = await h.db
      .insert(s.loginCodes)
      .values([code(ago(DAY + HOUR)), code(ago(DAY - HOUR))])
      .returning({ id: s.loginCodes.id });

    const challenge = (expiresAt: Date, n: number) => ({
      tokenHash: `${tag.slice(0, 30)}-c${n}`,
      staffUserId,
      kind: 'MFA_VERIFY' as const,
      expiresAt,
    });
    const challenges = await h.db
      .insert(s.authChallenges)
      .values([challenge(ago(DAY + HOUR), 0), challenge(ago(DAY - HOUR), 1)])
      .returning({ id: s.authChallenges.id });

    const session = (n: number, expiresAt: Date, revokedAt: Date | null = null) => ({
      tokenHash: `${tag.slice(0, 30)}-s${n}`,
      principalType: 'STAFF' as const,
      staffUserId,
      facilityId,
      expiresAt,
      idleExpiresAt: expiresAt,
      revokedAt,
    });
    const future = new Date(now.getTime() + DAY);
    const sessions = await h.db
      .insert(s.sessions)
      .values([
        session(0, ago(31 * DAY)), // long expired
        session(1, future, ago(31 * DAY)), // long revoked
        session(2, ago(29 * DAY)), // recently expired
        session(3, future, ago(29 * DAY)), // recently revoked
        session(4, future), // live
      ])
      .returning({ id: s.sessions.id });

    await h.db.insert(s.rateLimitBuckets).values([
      { key: `${tag}-old`, windowStart: ago(DAY + HOUR), count: 1 },
      { key: `${tag}-new`, windowStart: ago(HOUR), count: 1 },
    ]);

    const [audit] = await h.db
      .insert(s.auditLogs)
      .values({
        facilityId,
        actorType: 'ANON',
        action: 'RETENTION_TEST',
        resourceType: 'test',
        createdAt: ago(400 * DAY),
      })
      .returning({ id: s.auditLogs.id });

    await purgeExpired(h.db, now);

    const left = async (
      table: typeof s.loginCodes | typeof s.authChallenges | typeof s.sessions,
      ids: string[],
    ) =>
      (await h.db.select({ id: table.id }).from(table).where(inArray(table.id, ids))).map((r) => r.id).sort();

    expect(
      await left(
        s.loginCodes,
        codes.map((r) => r.id),
      ),
    ).toEqual([codes[1]!.id]);
    expect(
      await left(
        s.authChallenges,
        challenges.map((r) => r.id),
      ),
    ).toEqual([challenges[1]!.id]);
    expect(
      await left(
        s.sessions,
        sessions.map((r) => r.id),
      ),
    ).toEqual(
      sessions
        .slice(2)
        .map((r) => r.id)
        .sort(),
    );
    const buckets = await h.db
      .select({ key: s.rateLimitBuckets.key })
      .from(s.rateLimitBuckets)
      .where(inArray(s.rateLimitBuckets.key, [`${tag}-old`, `${tag}-new`]));
    expect(buckets.map((b) => b.key)).toEqual([`${tag}-new`]);
    expect(await h.db.select().from(s.auditLogs).where(eq(s.auditLogs.id, audit!.id))).toHaveLength(1);
  });
});
