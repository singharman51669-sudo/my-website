import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import nodemailer from 'nodemailer';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT_DIR = import.meta.dirname;

const ALLOWED_SERVICES = new Set([
  'Website Development',
  'Website Design',
  'Video Editing',
  'Graphic Design',
  'AI-Powered Website Creation',
  'Other',
]);

const ALLOWED_BUDGETS = new Set([
  'Under $100',
  '$100–$300',
  '$300–$500',
  '$500–$1,000',
  '$1,000+',
  'Not Decided Yet',
]);

const ALLOWED_TIMELINES = new Set([
  'ASAP',
  'Within 3-4 Days',
  'Within 1 Week',
  'Flexible',
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Simple in-memory rate limiter (per IP, max 6 submissions per 15 minutes)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX = 6;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(ip);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  if (entry.count >= RATE_MAX) {
    return true;
  }
  entry.count += 1;
  return false;
}

function cleanSingleLine(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n]+/g, ' ').trim().slice(0, maxLen);
}

function cleanMultiLine(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

function getSmtpConfig() {
  const host = process.env.SMTP_HOST?.trim() || '';
  const user = process.env.SMTP_USER?.trim() || '';
  const pass = process.env.SMTP_PASS?.trim() || '';
  const port = Number(process.env.SMTP_PORT) || 587;
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const toEmail = process.env.INQUIRY_TO_EMAIL?.trim() || 'armanhanda.work@gmail.com';
  return {
    configured: Boolean(host && user && pass),
    host,
    port,
    secure,
    user,
    pass,
    toEmail,
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const smtp = getSmtpConfig();
    res.json({ ok: true, emailConfigured: smtp.configured });
  });

  app.post('/api/inquiry', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        ok: false,
        configured: true,
        error: 'Too many inquiries sent recently. Please wait a few minutes and try again.',
      });
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ ok: false, error: 'Invalid request payload.' });
      return;
    }

    const fullName = cleanSingleLine(req.body.fullName, 100);
    const email = cleanSingleLine(req.body.email, 150);
    const businessName = cleanSingleLine(req.body.businessName, 120);
    const serviceRequired = cleanSingleLine(req.body.serviceRequired, 80);
    const projectBudget = cleanSingleLine(req.body.projectBudget, 60);
    const projectTimeline = cleanSingleLine(req.body.projectTimeline, 60);
    const projectDescription = cleanMultiLine(req.body.projectDescription, 3000);

    const fieldErrors: Record<string, string> = {};
    if (fullName.length < 2) {
      fieldErrors.fullName = 'Please enter your full name.';
    }
    if (!EMAIL_RE.test(email)) {
      fieldErrors.email = 'Please enter a valid email address.';
    }
    if (!ALLOWED_SERVICES.has(serviceRequired)) {
      fieldErrors.serviceRequired = 'Please select a valid service.';
    }
    if (!ALLOWED_BUDGETS.has(projectBudget)) {
      fieldErrors.projectBudget = 'Please select a valid budget range.';
    }
    if (!ALLOWED_TIMELINES.has(projectTimeline)) {
      fieldErrors.projectTimeline = 'Please select a valid project timeline.';
    }
    if (projectDescription.length < 15) {
      fieldErrors.projectDescription = 'Please share at least 15 characters describing your project.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      res.status(400).json({
        ok: false,
        error: 'Please review the highlighted fields.',
        fieldErrors,
      });
      return;
    }

    const smtp = getSmtpConfig();
    if (!smtp.configured) {
      res.status(503).json({
        ok: false,
        configured: false,
        error: 'Email delivery is not configured on the server yet. Please reach out directly via Email or WhatsApp below.',
      });
      return;
    }

    try {
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        auth: {
          user: smtp.user,
          pass: smtp.pass,
        },
      });

      const textBody = [
        'New Project Inquiry — ARMANXBUILDS',
        '----------------------------------------',
        `Full Name: ${fullName}`,
        `Email Address: ${email}`,
        `Company / Business: ${businessName || 'Not provided'}`,
        `Service Required: ${serviceRequired}`,
        `Project Budget: ${projectBudget}`,
        `Project Timeline: ${projectTimeline}`,
        '',
        'Project Description:',
        projectDescription,
      ].join('\n');

      await transporter.sendMail({
        from: `"ARMANXBUILDS Portfolio" <${smtp.user}>`,
        to: smtp.toEmail,
        replyTo: email,
        subject: `[ARMANXBUILDS Inquiry] ${serviceRequired} — ${fullName}`,
        text: textBody,
      });

      res.status(200).json({
        ok: true,
        message: 'Your project inquiry has been sent to Arman Singh (armanhanda.work@gmail.com). Thank you for reaching out!',
      });
    } catch (err) {
      console.error('Inquiry email delivery failed:', err instanceof Error ? err.message : 'Unknown error');
      res.status(502).json({
        ok: false,
        configured: true,
        error: 'Unable to send email at the moment. Please try again or contact Arman directly via Email or WhatsApp.',
      });
    }
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
