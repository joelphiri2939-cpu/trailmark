import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineString } from 'firebase-functions/params';
import firestore from '@google-cloud/firestore';

const BACKUP_BUCKET = defineString('BACKUP_BUCKET', { description: 'GCS bucket for Firestore exports (no gs:// prefix)' });

/** Daily full Firestore export to Cloud Storage. Needs: bucket exists; the functions service account has
 *  roles/datastore.importExportAdmin and roles/storage.admin on that bucket. Set a bucket lifecycle rule for retention. */
export const backupFirestore = onSchedule({ schedule: 'every day 02:00', timeZone: 'Africa/Lusaka', timeoutSeconds: 540 }, async () => {
  const client = new firestore.v1.FirestoreAdminClient();
  const project = process.env.GCLOUD_PROJECT;
  const [op] = await client.exportDocuments({ name: client.databasePath(project, '(default)'), outputUriPrefix: `gs://${BACKUP_BUCKET.value()}/firestore/${new Date().toISOString().slice(0, 10)}`, collectionIds: [] });
  console.log('Firestore export started', op.name);
});
