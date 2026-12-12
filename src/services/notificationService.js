const { DeviceSyncSession } = require('../models');

// FR-17: Notifikasi Multi-Channel (WhatsApp Fonnte + Mobile Push Notif FCM) untuk skor > 85
async function sendHighMatchAlerts({ job, draftId, distanceKm }) {
  if (!job || job.matchScore <= 85 || job.isScamBlocked) return;

  const messageText =
    `🚀 *JOBBER AI ALERT (${job.matchScore}% Match)*\n` +
    `Perusahaan: *${job.companyName}*\n` +
    `Posisi: *${job.jobTitle}*\n` +
    `Daerah: *${job.region}* (${distanceKm ?? '-'} km dari lokasimu)\n` +
    `Buka draf sekarang: ${process.env.APP_BASE_URL || 'http://localhost:3000'}/dashboard?draft=${draftId}`;

  // 1. WhatsApp Alert via Fonnte API
  if (process.env.FONNTE_TOKEN && process.env.MY_WA_NUMBER) {
    try {
      await fetch('https://api.fonnte.com/send', {
        method: 'POST',
        headers: {
          Authorization: process.env.FONNTE_TOKEN,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          target: process.env.MY_WA_NUMBER,
          message: messageText
        })
      });
    } catch (err) {
      console.error('[Fonnte WA Error]:', err.message);
    }
  }

  // 2. Native Push Notification via Firebase Cloud Messaging (FCM)
  if (process.env.FCM_SERVER_KEY) {
    try {
      const mobileSessions = await DeviceSyncSession.find({
        platform: 'mobile_app',
        fcmPushToken: { $ne: '' }
      });

      for (const session of mobileSessions) {
        await fetch('https://fcm.googleapis.com/fcm/send', {
          method: 'POST',
          headers: {
            Authorization: `key=${process.env.FCM_SERVER_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            to: session.fcmPushToken,
            notification: {
              title: `${job.matchScore}% Match: ${job.jobTitle}`,
              body: `${job.companyName} (${job.region}) • ${distanceKm ?? '-'} km dari lokasimu`
            },
            data: {
              draftId: String(draftId),
              region: job.region
            }
          })
        });
      }
    } catch (err) {
      console.error('[FCM Push Error]:', err.message);
    }
  }
}

module.exports = { sendHighMatchAlerts };