// backend/routes/upgradeRoutes.js — Recurring bookings, Kiosk wallboard, Public stats, Smart Ask, Developer Feedback Inbox & Backup/Restore

import express from 'express';
import db from '../db.js';
import { computeFloorStatusSnapshot } from '../services/floorStatusService.js';
import {
  cancelRecurringBookingSeries,
  createRecurringBookingSeries,
  listStudentRecurringSeries,
  previewRecurringBooking,
} from '../services/recurringBookings.js';
import { executeSmartAsk } from '../services/smartAsk.js';
import { createMailTransporter, getSmtpConfig, isValidEmail } from '../services/emailOtpAuth.js';
import { getCampusSettings, pushNotification } from '../services/policyAndNotifications.js';
import { recordAuditLog } from '../services/auditService.js';
import { publishCampusEvent } from '../services/eventBus.js';
import { resolveActor } from '../services/smartCampusOps.js';
import { getOrCreateVapidKeys, removePushSubscription, savePushSubscription } from '../services/webPushService.js';

const DEVELOPER_EMAIL = process.env.DEVELOPER_EMAIL || 'sincerely.puneet@gmail.com';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const BACKUP_COLLECTIONS = [
  'departments.json',
  'subjects.json',
  'teachers.json',
  'students.json',
  'classrooms.json',
  'laboratories.json',
  'timetable.json',
  'timetable_overrides.json',
  'classroom_reservations.json',
  'lab_bookings.json',
  'maintenance.json',
  'classroom_maintenance.json',
  'announcements.json',
  'blackouts.json',
  'event_requests.json',
  'issues.json',
  'waitlist.json',
  'appointments.json',
  'recurring_series.json',
  'developer_feedback.json',
  'notifications.json',
  'settings.json',
];

function sanitizeText(value, maxLen = 200) {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

export function createUpgradeRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  optionalResolveUser,
  getComputerLabStudent,
  publicApiLimiter,
  feedbackRateLimiter,
}) {
  const router = express.Router();

  // ---------- 1. Public Live Stats (for index.html landing badges) ----------
  router.get('/public/stats', publicApiLimiter, handleAsync(async (req, res) => {
    const [classrooms, laboratories, teachers, settings] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
      db.read('teachers.json'),
      getCampusSettings(),
    ]);
    const activeRooms = (Array.isArray(classrooms) ? classrooms : []).filter((c) => c && c.active !== false);
    const activeLabs = (Array.isArray(laboratories) ? laboratories : []).filter((l) => l && l.active !== false);
    const activeTeachers = (Array.isArray(teachers) ? teachers : []).filter((t) => t && t.active !== false);
    const buildings = new Set([
      ...activeRooms.map((r) => String(r.building || '').trim()).filter(Boolean),
      ...activeLabs.map((l) => String(l.building || '').trim()).filter(Boolean),
    ]);

    res.json({
      campusName: settings.campusName || 'MITS Gwalior CampusSpace',
      classrooms: activeRooms.length,
      labs: activeLabs.length,
      teachers: activeTeachers.length,
      buildings: buildings.size,
      generatedAt: new Date().toISOString(),
    });
  }));

  // ---------- 2. Public Corridor Kiosk Wallboard Feed (no PII) ----------
  router.get('/public/kiosk', publicApiLimiter, handleAsync(async (req, res) => {
    const [snapshot, announcements, settings] = await Promise.all([
      computeFloorStatusSnapshot({
        date: req.query.date,
        startTime: req.query.startTime,
        endTime: req.query.endTime,
        building: req.query.building,
        floor: req.query.floor,
        localDateKey,
        includeNext: true,
      }),
      db.read('announcements.json'),
      getCampusSettings(),
    ]);

    if (snapshot.errorStatus) {
      return res.status(snapshot.errorStatus).json({ message: snapshot.errorMessage });
    }

    const publicAnnouncements = (Array.isArray(announcements) ? announcements : [])
      .filter((a) => a && a.active !== false && ['all', 'students', ''].includes(String(a.audience || 'all').toLowerCase()))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 8)
      .map((a) => ({
        id: a.id,
        title: a.title || 'Campus Notice',
        message: a.message || a.summary || '',
        priority: a.priority || 'normal',
        createdAt: a.createdAt || '',
      }));

    res.json({
      campusName: settings.campusName || 'MITS Gwalior CampusSpace',
      operatingHours: settings.operatingHours || { startTime: '08:00', endTime: '20:00' },
      ...snapshot,
      announcements: publicAnnouncements,
      generatedAt: new Date().toISOString(),
    });
  }));

  // ---------- 3. Natural-Language Smart Ask Advisor ----------
  router.post('/smart-ask', authenticate, handleAsync(async (req, res) => {
    const query = sanitizeText(req.body?.query, 240);
    if (!query || query.length < 2) {
      return res.status(400).json({ message: 'Type what you are looking for (at least 2 characters).' });
    }
    const actor = await resolveActor(req).catch(() => null);
    const result = await executeSmartAsk({ query, actor });
    res.json(result);
  }));

  // ---------- 3b. Web Push Notification Subscriptions (VAPID) ----------
  router.get('/notifications/push-config', authenticate, handleAsync(async (req, res) => {
    const keys = await getOrCreateVapidKeys();
    res.json({
      supported: true,
      configured: Boolean(keys?.publicKey),
      publicKey: keys?.publicKey || '',
    });
  }));

  router.post('/notifications/push-subscribe', authenticate, handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const result = await savePushSubscription({
      subscription: req.body?.subscription || req.body,
      userId: req.user.id,
      studentId: actor?.studentId || '',
      teacherId: actor?.teacherId || '',
      role: req.user.role,
    });
    if (result.error) {
      return res.status(400).json({ message: result.error });
    }
    res.status(201).json({ message: 'Web push subscription saved.', id: result.subscription.id });
  }));

  router.delete('/notifications/push-subscribe', authenticate, handleAsync(async (req, res) => {
    const endpoint = req.body?.endpoint || req.query?.endpoint;
    const outcome = await removePushSubscription({ endpoint, userId: req.user.id });
    res.json({ message: outcome.removed ? 'Web push subscription removed.' : 'Subscription not found.', ...outcome });
  }));

  // ---------- 4. Recurring Weekly / Bi-Weekly Student Reservations ----------
  router.get('/student/recurring-bookings', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const profile = await getComputerLabStudent(req.user);
    const series = await listStudentRecurringSeries({
      userId: req.user.id,
      studentId: profile.studentId,
    });
    res.json({ series });
  }));

  router.post('/student/recurring-bookings/preview', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const studentIdentity = await getComputerLabStudent(req.user);
    const outcome = await previewRecurringBooking(req.body || {}, {
      user: req.user,
      studentIdentity,
      localDateKey,
    });
    res.status(outcome.status).json(outcome.body);
  }));

  router.post('/student/recurring-bookings', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const studentIdentity = await getComputerLabStudent(req.user);
    const outcome = await createRecurringBookingSeries(req.body || {}, {
      user: req.user,
      studentIdentity,
      localDateKey,
    });
    res.status(outcome.status).json(outcome.body);
  }));

  router.delete('/student/recurring-bookings/:seriesId', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const studentIdentity = await getComputerLabStudent(req.user);
    const outcome = await cancelRecurringBookingSeries({
      seriesId: req.params.seriesId,
      user: req.user,
      studentIdentity,
      todayKey: localDateKey(new Date()),
    });
    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- 5. In-App Developer Feedback Inbox ----------
  router.post('/feedback', feedbackRateLimiter, handleAsync(async (req, res) => {
    const actor = typeof optionalResolveUser === 'function' ? await optionalResolveUser(req) : null;
    const rawName = sanitizeText(req.body?.name, 100);
    const rawEmail = sanitizeText(req.body?.email || actor?.email || '', 254).toLowerCase();
    const rawCategory = sanitizeText(req.body?.category || 'feature', 40).toLowerCase();
    const category = ['feature', 'bug', 'praise', 'other'].includes(rawCategory) ? rawCategory : 'feature';
    const subject = sanitizeText(req.body?.subject, 140) || 'CampusSpace Feedback';
    const message = sanitizeText(req.body?.message, 1500);

    if (!message || message.length < 5) {
      return res.status(400).json({ message: 'Please enter a feedback message of at least 5 characters.' });
    }
    if (rawEmail && !EMAIL_REGEX.test(rawEmail) && !isValidEmail(rawEmail)) {
      return res.status(400).json({ message: 'Enter a valid reply email address or leave it blank.' });
    }

    const record = await db.add('developer_feedback.json', {
      name: rawName || (actor?.email ? actor.email.split('@')[0] : 'Campus User'),
      email: rawEmail,
      role: actor?.role || 'visitor',
      userId: actor?.id || '',
      category,
      subject,
      message,
      status: 'new',
      createdAt: new Date().toISOString(),
    });

    await pushNotification({
      targetRole: 'admin',
      type: 'developer_feedback',
      title: `New Developer Feedback (${category})`,
      message: `${record.name}: ${subject}`,
      meta: { feedbackId: record.id },
    });

    if (actor) {
      await recordAuditLog({
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'feedback.submitted',
        targetType: 'feedback',
        targetId: record.id,
        summary: `Submitted ${category} feedback: ${subject}`,
      });
    }

    // Best-effort SMTP forward to developer inbox when configured
    let emailed = false;
    try {
      const smtp = getSmtpConfig();
      if (smtp.configured) {
        const transporter = createMailTransporter();
        if (transporter) {
          await transporter.sendMail({
            from: smtp.from,
            to: DEVELOPER_EMAIL,
            replyTo: rawEmail || undefined,
            subject: `[CampusSpace ${category.toUpperCase()}] ${subject}`,
            text: `From: ${record.name} (${rawEmail || 'no email'}, role: ${record.role})\nCategory: ${category}\n\n${message}`,
          });
          emailed = true;
        }
      }
    } catch (_) {}

    res.status(201).json({
      message: emailed
        ? 'Feedback sent to Puneet Kumar Singh and saved in the CampusSpace inbox.'
        : 'Thank you! Your feedback has been saved to the CampusSpace inbox.',
      feedback: record,
    });
  }));

  router.get('/admin/feedback', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const items = await db.read('developer_feedback.json');
    const sorted = (Array.isArray(items) ? items : [])
      .filter(Boolean)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ feedback: sorted });
  }));

  router.patch('/admin/feedback/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const nextStatus = sanitizeText(req.body?.status, 30).toLowerCase();
    if (!['new', 'reviewed', 'resolved'].includes(nextStatus)) {
      return res.status(400).json({ message: 'Status must be new, reviewed, or resolved.' });
    }
    const updated = await db.update('developer_feedback.json', req.params.id, {
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) return res.status(404).json({ message: 'Feedback item not found.' });
    res.json({ feedback: updated });
  }));

  router.delete('/admin/feedback/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('developer_feedback.json', req.params.id);
    if (!existing) return res.status(404).json({ message: 'Feedback item not found.' });
    await db.delete('developer_feedback.json', req.params.id);
    res.json({ message: 'Feedback item deleted.' });
  }));

  // ---------- 6. Admin Full Database Backup Export & Restore ----------
  router.get('/admin/backup/export', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const entries = await Promise.all(
      BACKUP_COLLECTIONS.map(async (fileName) => {
        const value = await db.read(fileName);
        return [fileName, value];
      })
    );
    const collections = Object.fromEntries(entries);
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'backup.exported',
      targetType: 'database',
      summary: `Exported backup of ${BACKUP_COLLECTIONS.length} CampusSpace collections.`,
    });

    res.json({
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      storage: db.getStorageInfo(),
      collections,
    });
  }));

  router.post('/admin/backup/restore', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const rawCollections = req.body?.collections;
    if (!rawCollections || typeof rawCollections !== 'object' || Array.isArray(rawCollections)) {
      return res.status(400).json({ message: 'Invalid backup payload: provide a collections object.' });
    }

    const keys = Object.keys(rawCollections).filter((k) => BACKUP_COLLECTIONS.includes(k));
    if (!keys.length) {
      return res.status(400).json({ message: 'No recognized CampusSpace collections found in backup payload.' });
    }

    for (const fileName of keys) {
      const val = rawCollections[fileName];
      if (fileName === 'settings.json') {
        if (!val || typeof val !== 'object' || Array.isArray(val)) {
          return res.status(400).json({ message: 'Collection settings.json must be an object.' });
        }
      } else if (!Array.isArray(val)) {
        return res.status(400).json({ message: `Collection ${fileName} must be an array.` });
      }
    }

    await Promise.all(keys.map((fileName) => db.write(fileName, rawCollections[fileName])));

    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'backup.restored',
      targetType: 'database',
      summary: `Restored ${keys.length} collection(s) from JSON backup (${keys.join(', ')}).`,
    });
    publishCampusEvent('floor-status', { reason: 'backup_restored' });

    res.json({
      message: `Successfully restored ${keys.length} collection(s).`,
      restoredCollections: keys,
    });
  }));

  return router;
}
