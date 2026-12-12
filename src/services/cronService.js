const cron = require('node-cron');
const { ApplicationDraft, JobPortal } = require('../models');

// FR-04 (Pemindai terjadwal) & FR-09 (Reminder Follow-Up H+7)
function startCronJobs(io) {
  // Setiap 1 jam cek lamaran yang melewati H+7 (7 hari kerja)
  cron.schedule('0 * * * *', async () => {
    try {
      const now = new Date();
      const overdueDrafts = await ApplicationDraft.find({
        status: { $in: ['Terkirim', 'Applied via Form', 'Applied via Company Web'] },
        followUpDueAt: { $lte: now },
        isFollowUpReminded: false
      }).populate('jobId');

      for (const draft of overdueDrafts) {
        draft.isFollowUpReminded = true;
        await draft.save();

        if (io && draft.jobId) {
          io.to('owner_room').emit('sync:robot_suggestion', {
            type: 'followup_h7',
            draftId: String(draft._id),
            text: `Ingatkan follow-up H+7 untuk lamaran ${draft.jobId.jobTitle} di ${draft.jobId.companyName}.`
          });
        }
      }
    } catch (err) {
      console.error('[Cron H+7 Error]:', err.message);
    }
  });

  // Pembaruan stempel pemindaian portal setiap 6 jam
  cron.schedule('0 */6 * * *', async () => {
    try {
      await JobPortal.updateMany({}, { $set: { lastScannedAt: new Date() } });
      if (io) {
        io.to('owner_room').emit('sync:portals_scanned', { scannedAt: new Date() });
      }
    } catch (err) {
      console.error('[Cron Portal Scan Error]:', err.message);
    }
  });
}

module.exports = { startCronJobs };