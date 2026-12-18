import { Settings } from '../models/index.js';

export async function getSettings() {
  let s = await Settings.findById('company').lean();
  if (!s) {
    await Settings.updateOne({ _id: 'company' }, { $setOnInsert: { _id: 'company' } }, { upsert: true });
    s = await Settings.findById('company').lean();
  }
  return s!;
}
export type CompanySettings = Awaited<ReturnType<typeof getSettings>>;
