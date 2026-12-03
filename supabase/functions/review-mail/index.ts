import nodemailer from 'npm:nodemailer@10.6.3';
import { createReviewMailHandler } from './handler.mjs';

Deno.serve(createReviewMailHandler({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY'),
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  REVIEW_MAIL_DISPATCH_KEY: Deno.env.get('REVIEW_MAIL_DISPATCH_KEY'),
  REVIEW_MAIL_SITE_URL: Deno.env.get('REVIEW_MAIL_SITE_URL'),
  REVIEW_MAIL_DEFAULT_SENDER: Deno.env.get('REVIEW_MAIL_DEFAULT_SENDER'),
}, {
  async sendMail(settings, to, message, id) {
    const smtp = nodemailer.createTransport({
      host: 'smtp.qq.com', port: 465, secure: true,
      dnsTimeout: 4000, connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 10000,
      auth: { user: settings.sender, pass: settings.password },
      tls: { minVersion: 'TLSv1.2', servername: 'smtp.qq.com', rejectUnauthorized: true },
    });
    const result = await smtp.sendMail({
      from: { name: '公益标书', address: settings.sender }, to,
      subject: message.subject, text: message.text, ...(id && { messageId: `<${id}>` }),
      disableFileAccess: true, disableUrlAccess: true,
    });
    if (result.accepted?.length !== 1) throw new Error('SMTP recipient not accepted');
  },
}));
