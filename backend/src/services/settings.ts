import { eq } from 'drizzle-orm';
import { getDb } from '../config/db.js';
import { settings } from '../db/schema/index.js';
import { withId } from '../db/serialize.js';

export async function getSettings() {
  const db = getDb();
  let [s] = await db.select().from(settings).where(eq(settings.id, 'company')).limit(1);
  if (!s) {
    await db.insert(settings).values({ id: 'company' }).onConflictDoNothing();
    [s] = await db.select().from(settings).where(eq(settings.id, 'company')).limit(1);
  }
  return withId(s!);
}
export type CompanySettings = Awaited<ReturnType<typeof getSettings>>;
